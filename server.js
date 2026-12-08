#!/usr/bin/env node
/**
 * jsbeeb MCP Server
 *
 * Exposes a headless BBC Micro emulator to AI assistants via the Model
 * Context Protocol.  Start it with:
 *
 *   node server.js
 *
 * and connect it from Claude Desktop, Cursor, or any MCP-compatible client
 * by adding it to mcp_servers in the client config.
 *
 * Capabilities:
 *   - Boot any machine jsbeeb emulates (BBC B, BBC Master, Acorn Atom)
 *   - Load and run BBC BASIC programs
 *   - Load discs and tapes
 *   - Type at the keyboard
 *   - Capture text output
 *   - Take screenshots (PNG, base64-encoded)
 *   - Read/write memory
 *   - Inspect CPU registers
 *   - Persistent sessions (multiple machines at once)
 *   - One-shot `run_basic` convenience tool (no session management needed)
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { MachineSession, allModels, findModel } from "jsbeeb";
import { BBC } from "jsbeeb/src/keymap.js";
import { ATOM } from "jsbeeb/src/keymap-atom.js";
import { DefaultStationId, FileServerStationId } from "jsbeeb/src/econet.js";
import { PageHistory } from "jsbeeb/src/replay.js";
import { TraceDepth } from "jsbeeb/src/instruction-trace.js";
import { CoProcessor, coProcessorModelFor } from "jsbeeb/src/models.js";
import { snapshotFromJSON, snapshotToJSON } from "jsbeeb/src/snapshot.js";
import { AssertionError } from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";

// stdout is the JSON-RPC channel, and jsbeeb logs with console.log.
console.log = console.info = console.debug = console.error;

/**
 * How key_down and key_up name a key: by the machine's own name for it, the
 * one keyboard_state reports; or by BBC internal key number, INKEY number, or
 * column and row, so a test can press exactly the key a program's own scan
 * reads. Every way lands on the keyboard matrix directly, with no host
 * keyboard in between.
 */
const KeySelector = {
    key: z
        .string()
        .optional()
        .describe(
            "The key as the machine's own keyboard names it, which is how keyboard_state reports it. On a " +
                "BBC or Master: SHIFT, CTRL, RETURN, SPACE, DELETE, ESCAPE, TAB, CAPSLOCK, SHIFTLOCK, COPY, UP, " +
                "DOWN, LEFT, RIGHT, F0–F9, A–Z, K0–K9 for the digits, and the engraved punctuation keys such as " +
                "COMMA, SEMICOLON_PLUS, COLON_STAR, AT, HAT_TILDE. The Atom has its own set: SHIFT, CTRL, " +
                "RETURN, REPT, LOCK, COPY, DELETE, ESCAPE, arrows, A–Z, K0–K9, MINUS_EQUALS and the like. An " +
                "unknown name is refused with the full list for the model",
        ),
    internal: z
        .number()
        .int()
        .min(0)
        .max(0x7f)
        .optional()
        .describe("BBC internal key number, as OSBYTE 121 and a game's keyboard scan use (X is 66, SPACE is 98)"),
    inkey: z
        .number()
        .int()
        .min(-0x80)
        .max(-1)
        .optional()
        .describe("Negative INKEY number, -1 to -128 (X is -67, SPACE is -99); the internal number is -inkey - 1"),
    col: z.number().int().min(0).max(15).optional().describe("Keyboard matrix column, given with row"),
    row: z.number().int().min(0).max(15).optional().describe("Keyboard matrix row, given with col"),
};

/** The matrix position of the key `name` in the model's own key table. */
function resolveKeyName(session, name) {
    const table = keyTable(session);
    const upper = name.toUpperCase();
    // The tables are plain objects, so "constructor" would otherwise resolve to a function.
    if (!Object.hasOwn(table, upper)) {
        throw new Error(`Unknown key name "${name}". Valid names: ${Object.keys(table).join(", ")}`);
    }
    return table[upper];
}

/** The matrix position of the one key the caller named. */
function resolveKey(session, { key, internal, inkey, col, row }) {
    if ((col === undefined) !== (row === undefined)) throw new Error("Give col and row together");
    const given = [key, internal, inkey, col].filter((v) => v !== undefined).length;
    if (given !== 1) throw new Error("Give exactly one of key, internal, inkey, or col and row");
    if (key !== undefined) return resolveKeyName(session, key);
    if (col !== undefined) return [col, row];
    if (keyTable(session) !== BBC) throw new Error("Internal key numbers are the BBC's; on the Atom give col and row");
    const number = internal ?? -inkey - 1;
    return [number & 15, number >> 4];
}

/** Presses or releases the key `selector` names, and reports which matrix keys changed. */
function pressKey(session, selector, down) {
    const colRow = resolveKey(session, selector);
    requireKeyboard(session);
    const before = new Set(session.heldKeys().map(String));
    if (down) session.keyDownRaw(colRow);
    else session.keyUpRaw(colRow);
    const after = new Set(session.heldKeys().map(String));
    const changed = down
        ? session.heldKeys().filter((k) => !before.has(String(k)))
        : [...before].filter((k) => !after.has(k)).map((k) => k.split(",").map(Number));
    return changed.map((k) => describeKey(session, k));
}

// Every machine jsbeeb can build, by the short name findModel takes. The Tube models are
// second processors, not machines, and are the only ones without a short name.
const MachineModels = allModels.filter((m) => m.synonyms.length > 0);
const ModelNames = MachineModels.map((m) => m.synonyms[0]);
const ModelDescription = "Machine to emulate: " + MachineModels.map((m) => `${m.synonyms[0]} (${m.name})`).join(", ");

// Only a guard against a slip: every frame costs the host this many times the CPU work.
const MaxCpuMultiplier = 16;

function secondsOfCycles(modelName, seconds) {
    return seconds * findModel(modelName).cyclesPerSecond;
}

function cyclesToSeconds(session, cycles) {
    const { model, cpuMultiplier } = session._machine.processor;
    return cycles / (model.cyclesPerSecond * cpuMultiplier);
}

/**
 * Which memory a read or write hits where the map is paged: the sideways
 * bank at &8000 to &BFFF, and on a Master shadow or main RAM at &3000 to
 * &7FFF. Left out, the access sees whatever the machine has paged in.
 */
const PagingParams = {
    bank: z
        .number()
        .int()
        .min(0)
        .max(15)
        .optional()
        .describe(
            "Sideways ROM/RAM bank to page at &8000–&BFFF for this access, instead of the one ROMSEL selects " +
                "(12 to 15 on B-stock and B-MOS0.10, which have four sockets)",
        ),
    shadow: z
        .boolean()
        .optional()
        .describe("On a Master, use shadow RAM (true) or main RAM (false) at &3000–&7FFF, whatever ACCCON says"),
};

/** What the machine has paged in, and any override this access used, so the caller knows what it read. */
function pagingReport(session, { bank, shadow }) {
    const paging = session.pagingState();
    if (bank !== undefined) paging.bank = bank;
    if (shadow !== undefined) paging.shadow = shadow;
    return paging;
}

const RomRef = z
    .string()
    .min(1)
    .describe(
        "A sideways ROM image, as jsbeeb names one: a file under jsbeeb's own roms folder by its name there " +
            "('ats-3.0.rom', 'b1770/zADFS.ROM'), a file: URL for any other file on this machine (a bare path " +
            "is looked for under that folder), an http(s): URL, or 'github:owner/repo[@ref]/path'. A zip holding " +
            "a .rom is opened",
    );

const DiscParams = {
    image_path: z
        .string()
        .optional()
        .describe("Absolute path to a disc image on this machine: .ssd, .dsd, .adf, or a zip holding one"),
    image_ref: z
        .string()
        .optional()
        .describe(
            "A disc as jsbeeb's own URL names it: 'sth:Acornsoft/Elite.zip' for a Stairway to Hell disc, " +
                "'hfe:<path>' for one from the BBC disc archive, 'bitshifters:<path>' for one of the Bitshifters' " +
                "demos, 'github:owner/repo[@ref]/path' for a file in a GitHub repo (ref '~latest' is the tag of " +
                "its latest release), or an http(s) or file: URL",
        ),
};

/** The reference the session's resolver takes for a disc or tape given by path or by reference. */
function mediaRef({ image_path, image_ref }) {
    if (!image_path === !image_ref) throw new Error("Give exactly one of image_path or image_ref");
    return image_path ? pathToFileURL(image_path).href : image_ref;
}

/** The model's own key table, mapping key names to matrix positions. */
function keyTable(session) {
    return findModel(session.modelName).isAtom ? ATOM : BBC;
}

/** A held key as keyboard_state reports it: matrix position, name, and on a BBC the numbers programs use. */
function describeKey(session, [col, row]) {
    const table = keyTable(session);
    const key = { col, row };
    const name = Object.keys(table).find((k) => table[k][0] === col && table[k][1] === row);
    if (name) key.name = name;
    if (table === BBC) {
        key.internal = (row << 4) | col;
        key.inkey = -(key.internal + 1);
    }
    return key;
}

function keyboardState(session) {
    return {
        held_keys: session.heldKeys().map((k) => describeKey(session, k)),
        typing_pending: session.typingPending,
    };
}

/**
 * Typing from type_input that a breakpoint cut short keeps the keyboard until
 * it finishes, and a key pressed meanwhile would be lost. Tools that press
 * keys refuse instead, and tools that reset drop the typing first.
 */
function requireKeyboard(session) {
    if (session.typingPending) {
        throw new Error(
            "type_input is still typing (a breakpoint stopped it part way): run the machine on to let it " +
                "finish, or call release_all_keys to drop it",
        );
    }
}

/** Drops any typing still pending, reporting whether there was any. */
function cancelPendingTyping(session) {
    const cancelled = session.typingPending;
    session.cancelTyping();
    return cancelled;
}

/**
 * SHIFT+BREAK, after putting the disc `ref` names in drive 0 if given. The session's autoboot runs until drive 0
 * starts and throws when the MOS will not boot; it refuses pending typing, so that is dropped first.
 */
async function autobootMachine(session, { hard = true, ref } = {}) {
    const cancelledTyping = cancelPendingTyping(session);
    const { name, ignored, framesHeld, bootRequested, completed } =
        ref === undefined ? await session.autoboot({ hard }) : await session.bootDisc(ref, { hard });
    return addBreakpointStop(session, {
        ...(name !== undefined && { disc: name, ignored }),
        frames_held: framesHeld,
        boot_requested: bootRequested,
        drive_started: completed,
        cancelled_typing: cancelledTyping,
    });
}

const AutobootNote =
    "Runs only until drive 0 starts (frames_held says how long SHIFT was held, drive_started whether it did), " +
    "so follow with run_until_prompt or run_for_cycles to let the boot finish. Fails, with the machine left " +
    "where it stopped, if the MOS does not ask the filing system to boot (as on a machine configured to boot " +
    "on BREAK, where SHIFT means do not boot), if drive 0 does not start, or if keys are held (release_all_keys). " +
    "Not on the Atom.";

// ---------------------------------------------------------------------------
// Session store
// ---------------------------------------------------------------------------

const sessions = new Map(); // sessionId → MachineSession

// What create_machine fitted: MachineSession.restore doesn't check the machine is fitted as the saved one was.
const fittings = new WeakMap(); // MachineSession → { tube, econet, station_id, video_nula, ..., os }

/** How restore_state names a fitting's value: no os is the model's own OS. */
function fittedName(key, value) {
    return value ?? (key === "os" ? "the model's own" : "none");
}

// Snapshots are big (RAM plus every ROM bank), so they stay here and only their
// IDs cross the wire.  They outlive the session they came from, which is what
// lets one state seed several machines.
const states = new Map(); // stateId → { model, label, saved_from, saved_at, snapshot }

const coverages = new WeakMap(); // MachineSession → Coverage, while start_coverage is recording

// A snapshot is about 0.4MB, so this caps the store around 40MB: far more than
// any real checkpointing needs, and enough to stop a runaway caller filling the
// heap and taking every live session down with it.
const MaxSavedStates = 100;
const MaxStateLabelLength = 200;

/** The CPU registers with the frame and cycle counters, as every tool that reports a stop returns them. */
function registersWithCounters(session) {
    return { ...session.registers(), frame_count: session.frameCount, elapsed_cycles: session.elapsedCycles };
}

/** The breakpoint hit since the last call to this, if any, cleared so the next run is not stopped by it again. */
function takeBreakpointHit(session) {
    const hit = session.hitBreakpoint();
    if (hit) session.resetBreakpointHits();
    return hit;
}

/**
 * A breakpoint hit during an earlier call that did not report it is reported
 * before anything more runs, so the caller sees the machine where the
 * breakpoint left it.
 */
function pendingBreakpointResult(session, clear, counters) {
    const hit = takeBreakpointHit(session);
    if (!hit) return null;
    return {
        ...counters,
        stopped_reason: "pending_breakpoint",
        output: session.drainOutput({ clear }),
        breakpoint: hit,
        registers: registersWithCounters(session),
    };
}

/** Adds what a run stopped by a breakpoint reports to `result`. */
function addBreakpointStop(session, result) {
    const hit = takeBreakpointHit(session);
    if (!hit) return result;
    return {
        ...result,
        completed: false,
        stopped_reason: "breakpoint",
        breakpoint: hit,
        registers: registersWithCounters(session),
    };
}

function hexAddress(address) {
    return `0x${address.toString(16).padStart(4, "0")}`;
}

const AddressSpaceSize = 0x10000;
const SidewaysStart = 0x8000;
const SidewaysSize = 0x4000;
const AndyEnd = 0x9000;
const RomselAndy = 0x80;
const SidewaysBanks = 16;
const AndySlot = SidewaysBanks;
// The longest 6502 instruction, so executed addresses no further apart are taken as one stretch of code.
const MaxInstructionLength = 3;

/**
 * Counts how often each instruction address runs, telling apart the sideways
 * banks (and on a Master, ANDY) that share &8000 to &BFFF.
 */
class Coverage {
    constructor(session) {
        const cpu = session._machine.processor;
        const hasBanks = !findModel(session.modelName).isAtom;
        const isMaster = cpu.model.isMaster;
        const counts = new Float64Array(AddressSpaceSize + (SidewaysBanks + 1) * SidewaysSize);
        this.counts = counts;
        this.stop = session.onExecute((pc) => {
            const offset = pc - SidewaysStart;
            if (!hasBanks || offset < 0 || offset >= SidewaysSize) {
                counts[pc]++;
                return;
            }
            const slot = isMaster && cpu.romsel & RomselAndy && pc < AndyEnd ? AndySlot : cpu.pagedBank;
            counts[AddressSpaceSize + slot * SidewaysSize + offset]++;
        });
    }

    /** Each stretch of executed code and the busiest addresses, at most `maxRanges` and `maxHotSpots` of them. */
    summary({ maxRanges, maxHotSpots }) {
        const regions = [{ base: 0, start: 0, length: AddressSpaceSize }];
        for (let slot = 0; slot <= AndySlot; slot++) {
            regions.push({
                base: AddressSpaceSize + slot * SidewaysSize,
                start: SidewaysStart,
                length: slot === AndySlot ? AndyEnd - SidewaysStart : SidewaysSize,
                bank: slot === AndySlot ? "andy" : slot,
            });
        }
        const ranges = [];
        const executed = [];
        let instructions = 0;
        for (const { base, start, length, bank } of regions) {
            let range = null;
            for (let offset = 0; offset < length; offset++) {
                const count = this.counts[base + offset];
                if (!count) continue;
                const address = start + offset;
                instructions += count;
                executed.push({ address, bank, count });
                if (range && address - range.end <= MaxInstructionLength) {
                    range.end = address;
                    range.addresses++;
                    range.executions += count;
                } else {
                    range = {
                        order: ranges.length,
                        start: address,
                        end: address,
                        bank,
                        addresses: 1,
                        executions: count,
                    };
                    ranges.push(range);
                }
            }
        }
        const busiestFirst = (a, b) => b.executions - a.executions;
        const shown = ranges.length <= maxRanges ? ranges : ranges.toSorted(busiestFirst).slice(0, maxRanges);
        const hotSpots = executed.sort((a, b) => b.count - a.count).slice(0, maxHotSpots);
        return {
            instructions_executed: instructions,
            unique_addresses: executed.length,
            ranges_total: ranges.length,
            ranges: shown
                .sort((a, b) => a.order - b.order)
                .map(({ start, end, bank, addresses, executions }) => ({
                    startHex: hexAddress(start),
                    endHex: hexAddress(end),
                    bank,
                    addresses,
                    executions,
                })),
            hot_spots: hotSpots.map(({ address, bank, count }) => ({ addressHex: hexAddress(address), bank, count })),
        };
    }
}

/** Stops any coverage the session is recording and forgets it, returning what was recorded. */
function endCoverage(session) {
    const coverage = coverages.get(session);
    if (!coverage) return null;
    coverage.stop();
    coverages.delete(session);
    return coverage;
}

function requireSession(sessionId) {
    const s = sessions.get(sessionId);
    if (!s) throw new Error(`No session with id "${sessionId}". Call create_machine first.`);
    return s;
}

function newSessionId() {
    return crypto.randomUUID();
}

// ---------------------------------------------------------------------------
// MCP server
// ---------------------------------------------------------------------------

const server = new McpServer({
    name: "jsbeeb",
    version: "0.1.0",
});

// A client may send a call before the last has answered. One session's calls run one at a time, as a step back or
// a reset landing between the slices of a run would leave that run going on from a machine it never reached.
const sessionQueues = new Map(); // sessionId → its latest call, settled

/**
 * Registers a tool as server.tool does, running the calls that name the same session_id one after another, and
 * writing what the BBC has written to its VDFS folder before each answers, so the caller can look there.
 */
function tool(name, description, schema, handler) {
    server.tool(name, description, schema, (args, extra) => {
        const { session_id } = args;
        if (!session_id) return handler(args, extra);
        const call = (sessionQueues.get(session_id) ?? Promise.resolve()).then(async () => {
            try {
                return await handler(args, extra);
            } finally {
                await sessions.get(session_id)?.flushVdfs();
            }
        });
        const settled = call.then(
            () => {},
            () => {},
        );
        sessionQueues.set(session_id, settled);
        settled.then(() => {
            if (sessionQueues.get(session_id) === settled) sessionQueues.delete(session_id);
        });
        return call;
    });
}

// ---------------------------------------------------------------------------
// Tool: create_machine
// ---------------------------------------------------------------------------

tool(
    "create_machine",
    "Boot one of the machines jsbeeb emulates and return a session ID for use with all other tools. " +
        "The machine runs until the BASIC prompt before this call returns, unless wait_for_prompt is false.",
    {
        model: z.enum(ModelNames).default("B-DFS1.2").describe(ModelDescription),
        boot_timeout_secs: z
            .number()
            .positive()
            .default(30)
            .describe("Max seconds of emulated time to wait for the boot prompt, with wait_for_prompt"),
        wait_for_prompt: z
            .boolean()
            .default(true)
            .describe(
                "Run the machine to its prompt before returning, failing (and keeping no machine) if it gets " +
                    "none within boot_timeout_secs. With false, return at power-on with nothing run and no " +
                    "boot_output, for a machine that may stop short of a prompt: run_for_cycles, run_until_prompt, screenshot and " +
                    "reset take it from there",
            ),
        os: z
            .string()
            .min(1)
            .optional()
            .describe(
                "An OS image to run in place of the model's, named as a ROM is (see bank_roms): 16K, or 16K " +
                    "followed by ROMs for the top sideways banks, as jsbeeb's own are (a Master 128's whole " +
                    "image fills banks 9 to 15, a Compact's 13 to 15). The model's other ROMs still load below " +
                    "it, and bank_roms can fill a bank it leaves empty. A 16K Master OS leaves banks 9 to 15 " +
                    "empty: give its ROMs for the banks they shipped in, as the MOS pages some by number (its " +
                    "utilities ROM in 15, and the bank of its further code: 14 for MOS 3.20, 9 for 3.50), and " +
                    "the CMOS takes the language from 12 and the filing system from 9 by default. A fitting's " +
                    "ROM takes the highest free bank first, which is then 15: ANFS with econet and ATS with " +
                    "teletext_adaptor unless bank_roms names their files (anfs-4.25.rom, ats-3.0.rom) for " +
                    "another bank, and VDFS with vdfs_folder always, so a 16K Master OS cannot have VDFS. " +
                    "It should be of the model's " +
                    "family (a Master-series MOS on a Master or Compact): nothing checks it, and " +
                    "flush_keyboard_buffer looks for the keyboard buffer where the model's own OS keeps it. " +
                    "Not on the Atom",
            ),
        idle_address: z
            .number()
            .int()
            .min(0)
            .max(0xffff)
            .optional()
            .describe(
                "Where the OS waits for a key, which create_machine and run_until_prompt run to. By default " +
                    "the model's, or with os, found in the image: a Master-series MOS's BIT &E6 between BCC " +
                    "and BPL. Give it for an OS where it is not found, such as a BBC B's: without it, " +
                    "create_machine fails unless wait_for_prompt is false, and run_until_prompt fails on the " +
                    "machine made. The result gives the address in use as idle_address, when one is known",
            ),
        tube: z
            .union([z.boolean(), z.enum(Object.values(CoProcessor))])
            .default(false)
            .describe(
                "Attach a second processor: true for the one this model was sold with (a 3MHz 65C02 for a BBC B, " +
                    `the 4MHz 65C102 Turbo board for a Master), or "${CoProcessor.tube6502}" or ` +
                    `"${CoProcessor.turbo65c102}" to choose. Not on the Atom`,
            ),
        econet: z
            .boolean()
            .default(false)
            .describe(
                "Fit Econet, with a file server on the network. A Master gets the ANFS ROM too: *NET, then " +
                    "*I AM SYST logs on (MasterANFS boots into it, so *NET is not needed). A BBC B gets the " +
                    "network hardware but no NFS ROM, so it cannot log on. Not on the Atom",
            ),
        station_id: z
            .number()
            .int()
            .min(1)
            .max(FileServerStationId - 1)
            .optional()
            .describe(`This machine's Econet station number, with econet (default ${DefaultStationId})`),
        video_nula: z
            .boolean()
            .default(false)
            .describe(
                "Fit a VideoNuLA in place of the video ULA, for programs that use its extended palette " +
                    "and modes (written at &FE22 and &FE23). Not on the Atom",
            ),
        extra_roms: z
            .array(RomRef)
            .optional()
            .describe(
                "Sideways ROMs to fit in the banks the model leaves free, highest first, passing over its " +
                    "sideways RAM. Fails if there are not enough free banks. Not on the Atom",
            ),
        teletext_adaptor: z
            .boolean()
            .default(false)
            .describe(
                "Fit the Acorn teletext adaptor, receiving jsbeeb's recorded broadcasts. Its software is a " +
                    "sideways ROM, such as extra_roms ['ats-3.0.rom']. Not on the Atom",
            ),
        cpu_multiplier: z
            .number()
            .positive()
            .max(MaxCpuMultiplier)
            .default(1)
            .describe(
                "Run the CPU this many times as fast as the rest of the machine. Cycle counts are the CPU's, so " +
                    "a timeout in seconds (which counts cycles at the model's own speed) covers less of the " +
                    "machine's time; the seconds reported by history and who_wrote allow for it",
            ),
        vdfs_folder: z
            .string()
            .optional()
            .describe(
                "Absolute path of a folder on this machine to serve to the BBC as the VDFS filing system: its " +
                    "files are the BBC's, and what the BBC saves lands in it. Select it with type_input '*VDFS' " +
                    "(a break leaves the DFS or ADFS in charge). Everything the BBC has written, open files " +
                    "included, is in the folder by the time each call returns. As with Econet, no history is " +
                    "kept, since a replay cannot repeat the folder. Not on the Atom or the B with MOS 0.10",
            ),
        bank_roms: z
            .array(
                z.object({
                    bank: z.number().int().min(0).max(15).describe("The sideways bank to fit it in"),
                    rom: RomRef,
                }),
            )
            .optional()
            .describe(
                "Sideways ROMs to fit in the banks they name, before extra_roms fill the rest. Fails for a bank " +
                    "the model has no socket for (B-stock and B-MOS0.10 have only 12 to 15), one its own ROMs or " +
                    "fittings fill, or one named twice. A sideways RAM bank takes the image as its contents. " +
                    "Not on the Atom",
            ),
        cmos: z
            .array(
                z.object({
                    byte: z
                        .number()
                        .int()
                        .min(0)
                        .describe("The byte's number as *CONFIGURE's CMOS map numbers it, from 0"),
                    value: z.number().int().min(0).max(255),
                }),
            )
            .optional()
            .describe(
                "On a Master or Master Compact, CMOS (on the Compact, EEPROM) bytes to set before the machine " +
                    "first starts, over the model's defaults; Econet's station number goes over these. Fails for " +
                    "a byte the chip does not have, or on any other model",
            ),
    },
    async ({
        model,
        boot_timeout_secs,
        wait_for_prompt,
        os,
        idle_address,
        tube,
        econet,
        station_id,
        video_nula,
        teletext_adaptor,
        cpu_multiplier,
        vdfs_folder,
        extra_roms,
        bank_roms,
        cmos,
    }) => {
        const modelSpec = findModel(model);
        const { isAtom } = modelSpec;
        if (econet && isAtom) throw new Error("The Atom has no Econet");
        if (video_nula && isAtom) throw new Error("The Atom has no video ULA to replace with a VideoNuLA");
        if (teletext_adaptor && isAtom) throw new Error("The Atom has no teletext adaptor");
        if (extra_roms?.length && isAtom) throw new Error("The Atom has no sideways ROM banks to load a ROM into");
        if (os !== undefined && isAtom) throw new Error("The Atom's OS cannot be replaced");
        if (vdfs_folder !== undefined && !isAbsolute(vdfs_folder)) {
            throw new Error(`vdfs_folder must be an absolute path, not "${vdfs_folder}"`);
        }
        const session = new MachineSession(model, {
            tube,
            econet,
            stationId: station_id,
            hasVideoNula: video_nula,
            hasTeletextAdaptor: teletext_adaptor,
            cpuMultiplier: cpu_multiplier,
            vdfsFolder: vdfs_folder,
            extraRoms: extra_roms,
            bankRoms: bank_roms,
            ...(cmos && { cmos: { initial: Object.fromEntries(cmos.map(({ byte, value }) => [byte, value])) } }),
            os,
            idleAddress: idle_address,
        });
        const vdfs = vdfs_folder !== undefined;
        fittings.set(session, {
            tube: coProcessorModelFor(modelSpec, tube)?.name ?? false,
            econet,
            station_id: econet ? (station_id ?? DefaultStationId) : undefined,
            video_nula,
            teletext_adaptor,
            cpu_multiplier,
            vdfs,
            os,
        });
        await session.initialise();
        // No replay can repeat a network or a host folder, so such a machine keeps no history to pay for.
        if (!econet && !vdfs) session.keepHistory(PageHistory);
        // A given OS may have no idle address to find: a machine that waits for its prompt needs one given.
        let idleAddress;
        try {
            idleAddress = session.idleAddress;
        } catch (error) {
            if (wait_for_prompt) throw new Error(`${error.message} with idle_address`, { cause: error });
        }
        let bootOutput;
        if (wait_for_prompt) {
            try {
                bootOutput = await session.boot(boot_timeout_secs);
            } catch (error) {
                // How the run says it ended without reaching the prompt.
                if (!(error instanceof AssertionError)) throw error;
                throw new Error(
                    `The ${model} reached no prompt in ${boot_timeout_secs} emulated seconds. With ` +
                        "wait_for_prompt false, create_machine keeps the machine at power-on instead",
                    { cause: error },
                );
            }
        }
        const id = newSessionId();
        sessions.set(id, session);
        return {
            content: [
                {
                    type: "text",
                    text: JSON.stringify({
                        session_id: id,
                        model,
                        ...(idleAddress !== undefined && { idle_address: idleAddress }),
                        ...(wait_for_prompt && { boot_output: bootOutput }),
                    }),
                },
            ],
        };
    },
);

// ---------------------------------------------------------------------------
// Tool: destroy_machine
// ---------------------------------------------------------------------------

tool(
    "destroy_machine",
    "Destroy a BBC Micro session and free its resources.",
    { session_id: z.string().describe("Session ID from create_machine") },
    async ({ session_id }) => {
        const s = sessions.get(session_id);
        if (s) {
            endCoverage(s);
            await s.flushVdfs();
            s.destroy();
            sessions.delete(session_id);
        }
        return { content: [{ type: "text", text: "Session destroyed." }] };
    },
);

// ---------------------------------------------------------------------------
// Tool: load_disc
// ---------------------------------------------------------------------------

tool(
    "load_disc",
    "Put a disc image in a drive, from a file on this machine (image_path) or from the archives or a " +
        "URL (image_ref). Zips are opened and the disc inside used. " +
        "After loading, use type_input to issue DFS commands (e.g. '*RUN hello', '*DIR', 'CHAIN\"\"'); " +
        "a disc in drive 1 is reached as ':1.name'.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        ...DiscParams,
        drive: z.number().int().min(0).max(1).default(0).describe("Drive to put the disc in"),
    },
    async ({ session_id, image_path, image_ref, drive }) => {
        const session = requireSession(session_id);
        const { name, ignored } = await session.loadDiscImage(mediaRef({ image_path, image_ref }), drive);
        return { content: [{ type: "text", text: JSON.stringify({ disc: name, drive, ignored }) }] };
    },
);

// ---------------------------------------------------------------------------
// Tool: load_tape
// ---------------------------------------------------------------------------

tool(
    "load_tape",
    "Put a tape (.uef, or a zip holding one) in the cassette recorder and press PLAY. The Atom's tape " +
        "runs at once; on a BBC or Master it runs when the OS starts the motor, so follow with type_input " +
        "'*TAPE' and then 'CHAIN\"\"' (or '*RUN', 'LOAD\"\"').",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        image_path: z.string().optional().describe("Absolute path to a tape image on this machine"),
        image_ref: z
            .string()
            .optional()
            .describe("A tape by URL: http(s), file:, or 'github:owner/repo[@ref]/path' as for discs"),
    },
    async ({ session_id, image_path, image_ref }) => {
        const session = requireSession(session_id);
        const ref = mediaRef({ image_path, image_ref });
        const { name, data, ignored } = await session.mediaResolver().resolve("tape", ref);
        await session.loadTape(name, data);
        return { content: [{ type: "text", text: JSON.stringify({ tape: name, ignored }) }] };
    },
);

// ---------------------------------------------------------------------------
// Tool: load_basic
// ---------------------------------------------------------------------------

tool(
    "load_basic",
    "Tokenise BBC BASIC source code and load it into the emulator's PAGE memory, " +
        "exactly as if you had typed it in and saved it. Does NOT run the program.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        source: z.string().describe("BBC BASIC source code (plain text, BBC dialect)"),
    },
    async ({ session_id, source }) => {
        const session = requireSession(session_id);
        await session.loadBasic(source);
        return { content: [{ type: "text", text: "BASIC program loaded into PAGE." }] };
    },
);

// ---------------------------------------------------------------------------
// Tool: type_input
// ---------------------------------------------------------------------------

tool(
    "type_input",
    "Type text at the current keyboard prompt (simulates key presses). " +
        "RETURN is pressed once after the text, unless the text already ends in a newline. " +
        "Use run_until_prompt after this to collect output. A breakpoint stops the typing part way: " +
        "completed is false, the breakpoint and registers are reported, and the rest is typed as the " +
        "machine runs on; until then key_down and key_up refuse, and release_all_keys drops it.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        text: z.string().describe("Text to type (e.g. 'RUN' or '10 PRINT\"HELLO\"')"),
    },
    async ({ session_id, text }) => {
        const session = requireSession(session_id);
        await session.type(text);
        const result = addBreakpointStop(session, { typed: text, completed: !session.typingPending });
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
    },
);

// ---------------------------------------------------------------------------
// Tool: run_until_prompt
// ---------------------------------------------------------------------------

tool(
    "run_until_prompt",
    "Run the emulator until it returns to a keyboard input prompt (e.g. the BASIC prompt after RUN completes). " +
        "Returns all text output that was written to the screen since the last call.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        timeout_secs: z.number().default(60).describe("Max emulated seconds to run before giving up"),
        clear: z
            .boolean()
            .default(true)
            .describe(
                "If true (default), clear the output buffer after returning it. " +
                    "Pass false to peek at accumulated output without consuming it.",
            ),
    },
    async ({ session_id, timeout_secs, clear }) => {
        const session = requireSession(session_id);
        const output = await session.runUntilPrompt(timeout_secs, { clear });
        return {
            content: [
                {
                    type: "text",
                    text: JSON.stringify(output),
                },
            ],
        };
    },
);

// ---------------------------------------------------------------------------
// Tool: screenshot
// ---------------------------------------------------------------------------

tool(
    "screenshot",
    "Capture the last fully-painted BBC Micro frame as a PNG image. " +
        "Returns a base64-encoded PNG of the full 1024×625 emulated display, plus the frame counter " +
        "so you can tell a genuinely new frame from the same one captured twice. " +
        "Tip: call run_until_prompt first to let the screen settle, or run_frames to step to the next frame.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        active_only: z
            .boolean()
            .default(true)
            .describe("If true, crop to the active display area and apply 2× pixel scaling for clarity"),
    },
    async ({ session_id, active_only }) => {
        const session = requireSession(session_id);
        const png = active_only ? await session.screenshotActive() : await session.screenshot();
        return {
            content: [
                {
                    type: "text",
                    text: JSON.stringify({ frame_count: session.frameCount }),
                },
                {
                    type: "image",
                    data: png.toString("base64"),
                    mimeType: "image/png",
                },
            ],
        };
    },
);

// ---------------------------------------------------------------------------
// Tool: read_memory
// ---------------------------------------------------------------------------

tool(
    "read_memory",
    "Read bytes from the BBC Micro's memory map. Returns an array of decimal byte values plus a hex dump, " +
        "and paging: romsel as last written, bank (the sideways bank it pages in at &8000–&BFFF) and on a " +
        "Master acccon, so a read of paged memory says which bank it came from. Pass bank or shadow to read a " +
        "particular one instead.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        address: z.number().int().min(0).max(0xffff).describe("Start address (0–65535)"),
        length: z.number().int().min(1).max(256).default(16).describe("Number of bytes to read (max 256)"),
        ...PagingParams,
    },
    async ({ session_id, address, length, bank, shadow }) => {
        const session = requireSession(session_id);
        const bytes = session.readMemory(address, length, { bank, shadow });
        const hexDump = formatHexDump(address, bytes);
        return {
            content: [
                {
                    type: "text",
                    text: JSON.stringify({
                        address,
                        addressHex: `0x${address.toString(16).toUpperCase()}`,
                        bytes,
                        hexDump,
                        paging: pagingReport(session, { bank, shadow }),
                    }),
                },
            ],
        };
    },
);

// ---------------------------------------------------------------------------
// Tool: write_memory
// ---------------------------------------------------------------------------

tool(
    "write_memory",
    "Write bytes into the BBC Micro's memory. " +
        "Useful for poking machine code, modifying variables, or patching running programs. " +
        "Pass bank or shadow to write into a particular bank, as for read_memory.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        address: z.number().int().min(0).max(0xffff).describe("Start address (0–65535)"),
        bytes: z.array(z.number().int().min(0).max(255)).describe("Array of byte values to write"),
        ...PagingParams,
    },
    async ({ session_id, address, bytes, bank, shadow }) => {
        const session = requireSession(session_id);
        session.writeMemory(address, bytes, { bank, shadow });
        return {
            content: [
                {
                    type: "text",
                    text: `Wrote ${bytes.length} byte(s) at 0x${address.toString(16).toUpperCase()}.`,
                },
            ],
        };
    },
);

// ---------------------------------------------------------------------------
// Tool: read_registers
// ---------------------------------------------------------------------------

tool(
    "read_registers",
    "Read the current 6502 CPU register state (PC, A, X, Y, stack pointer, processor status), " +
        "along with the frame and cycle counters.",
    { session_id: z.string().describe("Session ID from create_machine") },
    async ({ session_id }) => {
        const session = requireSession(session_id);
        return { content: [{ type: "text", text: JSON.stringify(registersWithCounters(session)) }] };
    },
);

// ---------------------------------------------------------------------------
// Tool: inspect_hardware
// ---------------------------------------------------------------------------

tool(
    "inspect_hardware",
    "Read the emulated hardware's internal state without side effects, which read_memory of a device " +
        "register cannot promise (reading a VIA's port register clears its interrupt flags). Gives each " +
        "device's registers by their datasheet names, plus what its debugger panel draws: both VIAs " +
        "(sysvia, uservia: ORA, ORB, DDRA, DDRB, IRA, IRB, the port pins, T1 and T2 counters and latches, " +
        "SR, ACR, PCR, IFR, IER), crtc, ula, nula, sound, fdc, acia, serial, adc (not on the Master Compact), tube, cmos and paging " +
        "(ROMSEL, the paged bank and a Master's ACCCON). An Atom has via and ppia. Leave device out for " +
        "everything the machine has; name one for just that. An unknown device is refused, naming the " +
        "devices this machine has.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        device: z.string().optional().describe("One device to read, such as sysvia; all of them when left out"),
    },
    async ({ session_id, device }) => {
        const session = requireSession(session_id);
        return { content: [{ type: "text", text: JSON.stringify(session.inspectHardware(device)) }] };
    },
);

// ---------------------------------------------------------------------------
// Tool: run_for_cycles
// ---------------------------------------------------------------------------

tool(
    "run_for_cycles",
    "Run the emulator for a number of CPU cycles (2MHz on a BBC, 1MHz on an Atom): that many to within " +
        "the instruction that finishes it, unless a breakpoint stops it first. " +
        "Useful for precise timing, or just to advance the clock a bit between interactions. " +
        "Do not use this to step frames: a frame is 40000 cycles with interlace on (the default) " +
        "but 39936 with it off, so a fixed step drifts against the display. Use run_frames instead. " +
        "Reports cycles_run, the cycles actually executed, and accumulated text output. A breakpoint " +
        "stops the run early: completed is false, stopped_reason is 'breakpoint', and the registers " +
        "(with elapsed_cycles) show where it stopped; the next call runs on from there. A breakpoint " +
        "hit during an earlier call that did not report it is reported first, " +
        "with stopped_reason 'pending_breakpoint' and cycles_run 0. " +
        "By default the output buffer is cleared after returning — " +
        "pass clear=false when using this as an intermediate step (e.g. between key_down and key_up) " +
        "to avoid losing output that you want to collect later via run_until_prompt.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        cycles: z.number().int().min(1).describe("Number of CPU cycles to execute"),
        clear: z
            .boolean()
            .default(true)
            .describe("If true (default), clear the output buffer after returning it. Pass false to peek."),
    },
    async ({ session_id, cycles, clear }) => {
        const session = requireSession(session_id);
        const pending = pendingBreakpointResult(session, clear, { cycles_run: 0, completed: false });
        if (pending) return { content: [{ type: "text", text: JSON.stringify(pending) }] };

        const startCycles = session.elapsedCycles;
        await session.runFor(cycles);
        const output = session.drainOutput({ clear });
        const result = addBreakpointStop(session, {
            cycles_run: session.elapsedCycles - startCycles,
            completed: true,
            output,
        });
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
    },
);

// ---------------------------------------------------------------------------
// Tool: run_frames
// ---------------------------------------------------------------------------

tool(
    "run_frames",
    "Run the emulator until it has painted another `count` frames, stopping on the paint itself. " +
        "Use this rather than run_for_cycles for anything frame-oriented: capturing consecutive " +
        "screenshots to see flicker or tearing, or stepping an animation. One frame is exactly one " +
        "new screenshot. Reports frames_run, cycles_run, and frame_count (which only ever climbs, " +
        "so compare it across calls to confirm the screen really did move on). " +
        "completed is false if the machine stopped painting or a breakpoint fired first; a breakpoint " +
        "stop reports stopped_reason 'breakpoint' and the registers, or 'pending_breakpoint' for a hit " +
        "an earlier call left unreported, as run_for_cycles does.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        count: z.number().int().min(1).max(10000).default(1).describe("Number of frames to advance"),
        clear: z
            .boolean()
            .default(true)
            .describe("If true (default), clear the output buffer after returning it. Pass false to peek."),
    },
    async ({ session_id, count, clear }) => {
        const session = requireSession(session_id);
        const pending = pendingBreakpointResult(session, clear, {
            frames_run: 0,
            cycles_run: 0,
            frame_count: session.frameCount,
            completed: false,
        });
        if (pending) return { content: [{ type: "text", text: JSON.stringify(pending) }] };

        const { framesRun, cyclesRun, completed } = await session.runFrames(count);
        const output = session.drainOutput({ clear });
        const result = addBreakpointStop(session, {
            frames_run: framesRun,
            cycles_run: cyclesRun,
            frame_count: session.frameCount,
            completed,
            output,
        });
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
    },
);

// ---------------------------------------------------------------------------
// Tool: run_until_address
// ---------------------------------------------------------------------------

tool(
    "run_until_address",
    "Run until the PC reaches an address, stopping before the instruction there runs, or until " +
        "timeout_secs of emulated time pass. Like a one-off execute breakpoint: give bank to stop only while " +
        "that sideways bank is paged in. reached says whether it got there; stopped_reason is 'address', " +
        "'timeout', or 'breakpoint' if a set breakpoint fired first ('pending_breakpoint', with cycles_run 0 and " +
        "reached false as nothing ran, for a hit an earlier call left unreported, as run_for_cycles does). An " +
        "execute breakpoint on the address itself still reports reached true and 'address', with that breakpoint " +
        "attached. Every result reports address, bank if given, cycles_run, the registers where it stopped, and " +
        "the text output. The next run starts with the instruction it stopped at.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        address: z.number().int().min(0).max(0xffff).describe("Address to run to (0–65535)"),
        bank: z
            .number()
            .int()
            .min(0)
            .max(15)
            .optional()
            .describe(
                "Only stop while this sideways bank is paged in at &8000–&BFFF, to stop in one ROM " +
                    "(12 to 15 on B-stock and B-MOS0.10)",
            ),
        timeout_secs: z.number().positive().default(30).describe("Max emulated seconds to run before giving up"),
        clear: z
            .boolean()
            .default(true)
            .describe("If true (default), clear the output buffer after returning it. Pass false to peek."),
    },
    async ({ session_id, address, bank, timeout_secs, clear }) => {
        const session = requireSession(session_id);
        const pending = pendingBreakpointResult(session, clear, {
            reached: false,
            address,
            addressHex: hexAddress(address),
            bank,
            cycles_run: 0,
        });
        if (pending) return { content: [{ type: "text", text: JSON.stringify(pending) }] };

        const startCycles = session.elapsedCycles;
        let reached = true;
        try {
            await session.runUntilAddress(address, timeout_secs, { bank });
        } catch (err) {
            // How runUntilAddress says the run ended without reaching the address.
            if (!(err instanceof AssertionError)) throw err;
            reached = false;
        }
        const breakpoint = takeBreakpointHit(session);
        const result = {
            reached,
            stopped_reason: reached ? "address" : breakpoint ? "breakpoint" : "timeout",
            address,
            addressHex: hexAddress(address),
            bank,
            cycles_run: session.elapsedCycles - startCycles,
            output: session.drainOutput({ clear }),
            registers: registersWithCounters(session),
        };
        if (breakpoint) result.breakpoint = breakpoint;
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
    },
);

// ---------------------------------------------------------------------------
// Tool: key_down
// ---------------------------------------------------------------------------

tool(
    "key_down",
    "Press and hold a key on the keyboard; use key_up to release it later. Name the key one way: " +
        "by the machine's own name for it, or by BBC internal key number, INKEY number, or col and row, " +
        "which is how to press exactly the key a game's own keyboard scan reads. Every way presses the " +
        "matrix key itself, so what goes down is what keyboard_state reports. Reports the key that went " +
        "down, with name and numbers.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        ...KeySelector,
    },
    async ({ session_id, ...selector }) => {
        const session = requireSession(session_id);
        const pressed = pressKey(session, selector, true);
        return { content: [{ type: "text", text: JSON.stringify({ pressed }) }] };
    },
);

// ---------------------------------------------------------------------------
// Tool: key_up
// ---------------------------------------------------------------------------

tool(
    "key_up",
    "Release a held key, named any of the ways key_down takes. Reports the matrix keys that came up.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        ...KeySelector,
    },
    async ({ session_id, ...selector }) => {
        const session = requireSession(session_id);
        const released = pressKey(session, selector, false);
        return { content: [{ type: "text", text: JSON.stringify({ released }) }] };
    },
);

// ---------------------------------------------------------------------------
// Tool: keyboard_state
// ---------------------------------------------------------------------------

tool(
    "keyboard_state",
    "Report the keyboard as the machine sees it: every key held, with its matrix column and row, its " +
        "name, and on a BBC its internal key number (as OSBYTE 121 and a keyboard scan use) and negative " +
        "INKEY number; and whether typing from an interrupted type_input is still pending. " +
        "Check this before a test that assumes nothing is held.",
    { session_id: z.string().describe("Session ID from create_machine") },
    async ({ session_id }) => {
        const session = requireSession(session_id);
        return { content: [{ type: "text", text: JSON.stringify(keyboardState(session)) }] };
    },
);

// ---------------------------------------------------------------------------
// Tool: release_all_keys
// ---------------------------------------------------------------------------

tool(
    "release_all_keys",
    "Release every held key and drop any typing still pending from an interrupted type_input, " +
        "so the keyboard is in a known state. Reports what was released.",
    { session_id: z.string().describe("Session ID from create_machine") },
    async ({ session_id }) => {
        const session = requireSession(session_id);
        const before = keyboardState(session);
        session.releaseAllKeys();
        const result = { released: before.held_keys, cancelled_typing: before.typing_pending };
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
    },
);

// ---------------------------------------------------------------------------
// Tool: flush_keyboard_buffer
// ---------------------------------------------------------------------------

tool(
    "flush_keyboard_buffer",
    "Empty the OS's keyboard buffer, throwing away keys pressed but not yet read, so a program " +
        "that is busy when they go down does not read them later. Unlike OSBYTE 21 it leaves a " +
        "function key's expansion still to come. Not on the Atom, whose OS has no buffer.",
    { session_id: z.string().describe("Session ID from create_machine") },
    async ({ session_id }) => {
        const session = requireSession(session_id);
        session.flushKeyboardBuffer();
        return { content: [{ type: "text", text: "Keyboard buffer emptied." }] };
    },
);

// ---------------------------------------------------------------------------
// Tool: reset
// ---------------------------------------------------------------------------

tool(
    "reset",
    "Reset the BBC Micro. With autoboot=true, holds SHIFT during reset to autoboot the disc in drive 0 " +
        `(SHIFT+BREAK). ${AutobootNote} ` +
        "Typing left pending by an interrupted type_input is dropped first (cancelled_typing).",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        hard: z.boolean().default(true).describe("Hard reset (power-on) if true, soft reset if false"),
        autoboot: z.boolean().default(false).describe("Hold SHIFT during reset to autoboot the disc in drive 0"),
    },
    async ({ session_id, hard, autoboot }) => {
        const session = requireSession(session_id);
        if (autoboot) {
            const booted = await autobootMachine(session, { hard });
            return { content: [{ type: "text", text: JSON.stringify({ reset: true, autoboot: true, ...booted }) }] };
        }
        const cancelledTyping = cancelPendingTyping(session);
        session.reset(hard);
        return {
            content: [{ type: "text", text: JSON.stringify({ reset: true, hard, cancelled_typing: cancelledTyping }) }],
        };
    },
);

// ---------------------------------------------------------------------------
// Tool: boot_disc
// ---------------------------------------------------------------------------

tool(
    "boot_disc",
    "Load a disc image, from a file here or from the archives or a URL as load_disc takes them, " +
        "and autoboot it (SHIFT+BREAK), as load_disc then reset with autoboot do. " +
        `${AutobootNote} Reports cancelled_typing if an interrupted type_input had to be dropped first.`,
    {
        session_id: z.string().describe("Session ID from create_machine"),
        ...DiscParams,
    },
    async ({ session_id, image_path, image_ref }) => {
        const session = requireSession(session_id);
        const booted = await autobootMachine(session, { ref: mediaRef({ image_path, image_ref }) });
        return { content: [{ type: "text", text: JSON.stringify({ booting: true, ...booted }) }] };
    },
);

// ---------------------------------------------------------------------------
// Tool: run_disc  (convenience: one-shot, no session management needed)
// ---------------------------------------------------------------------------

tool(
    "run_disc",
    "One-shot convenience tool: boot a BBC Micro, load a disc image, autoboot it " +
        "(SHIFT+BREAK), return all text output and optionally a screenshot, then destroy the session. " +
        "Like run_basic but for disc images.",
    {
        ...DiscParams,
        model: z.enum(ModelNames).default("B-DFS1.2").describe(ModelDescription),
        timeout_secs: z.number().default(30).describe("Max emulated seconds to allow the disc to boot and run"),
        screenshot: z.boolean().default(true).describe("Include a screenshot of the final screen state"),
    },
    async ({ image_path, image_ref, model, timeout_secs, screenshot: wantScreenshot }) => {
        const ref = mediaRef({ image_path, image_ref });
        const session = new MachineSession(model);
        try {
            await session.initialise();
            await session.boot(30);
            const { disc: name, ignored } = await autobootMachine(session, { ref });
            await session.runFor(secondsOfCycles(model, timeout_secs));
            const output = session.drainOutput();

            const result = { disc: name, ignored, output };

            if (wantScreenshot) {
                const png = await session.screenshotActive();
                return {
                    content: [
                        { type: "text", text: JSON.stringify(result) },
                        { type: "image", data: png.toString("base64"), mimeType: "image/png" },
                    ],
                };
            }

            return { content: [{ type: "text", text: JSON.stringify(result) }] };
        } finally {
            session.destroy();
        }
    },
);

// ---------------------------------------------------------------------------
// Tool: run_basic  (convenience: one-shot, no session management needed)
// ---------------------------------------------------------------------------

tool(
    "run_basic",
    "One-shot convenience tool: boot a BBC Micro, load a BASIC program, run it, " +
        "return all text output and a screenshot, then destroy the session. " +
        "Perfect for quickly trying out ideas without managing sessions.",
    {
        source: z.string().describe("BBC BASIC source code to run"),
        model: z.enum(ModelNames).default("B-DFS1.2").describe(ModelDescription),
        timeout_secs: z.number().default(30).describe("Max emulated seconds to allow the program to run"),
        screenshot: z.boolean().default(true).describe("Include a screenshot of the final screen state"),
    },
    async ({ source, model, timeout_secs, screenshot: wantScreenshot }) => {
        const session = new MachineSession(model);
        try {
            await session.initialise();
            await session.boot(30);
            await session.loadBasic(source);
            await session.type("RUN");
            const output = await session.runUntilPrompt(timeout_secs);

            const result = { output };

            if (wantScreenshot) {
                const png = await session.screenshotActive();
                return {
                    content: [
                        { type: "text", text: JSON.stringify(result) },
                        { type: "image", data: png.toString("base64"), mimeType: "image/png" },
                    ],
                };
            }

            return { content: [{ type: "text", text: JSON.stringify(result) }] };
        } finally {
            session.destroy();
        }
    },
);

// ---------------------------------------------------------------------------
// Sound chip tools
// ---------------------------------------------------------------------------

tool(
    "read_sound_state",
    "Read the SN76489 sound chip's current register state: tone periods for " +
        "channels 0–2, noise register, volume/attenuation for all 4 channels, " +
        "LFSR state, and which register is latched. Useful for verifying what " +
        "the program has written to the sound chip.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
    },
    async ({ session_id }) => {
        const session = requireSession(session_id);
        const sc = session._soundChip;
        if (!sc || !sc.getState) {
            return {
                content: [{ type: "text", text: "Sound chip not available (session may be using FakeSoundChip)" }],
            };
        }
        const state = sc.getState();
        // Convert tone periods to frequencies for convenience
        const freqs = state.tone.map((t) => (t === 0 ? 0 : 4000000 / (32 * t)));
        const lines = [
            `CH0: tone=${state.tone[0]} (${freqs[0].toFixed(1)}Hz) vol=${state.volume[0]}`,
            `CH1: tone=${state.tone[1]} (${freqs[1].toFixed(1)}Hz) vol=${state.volume[1]}`,
            `CH2: tone=${state.tone[2]} (${freqs[2].toFixed(1)}Hz) vol=${state.volume[2]}`,
            `CH3: noise=${state.noise} vol=${state.volume[3]}`,
            `Latched register: 0x${state.latchedRegister.toString(16).padStart(2, "0")}`,
            `LFSR: 0x${state.lfsr.toString(16).padStart(4, "0")}`,
        ];
        return { content: [{ type: "text", text: lines.join("\n") }] };
    },
);

tool(
    "start_sound_capture",
    "Start capturing all SN76489 sound chip writes. Every byte written to the " +
        "chip is logged with its cycle timestamp. Use stop_sound_capture to " +
        "retrieve the log. Clears any previous capture.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
    },
    async ({ session_id }) => {
        const session = requireSession(session_id);
        const sc = session._soundChip;
        if (!sc || !sc.startCapture) {
            return { content: [{ type: "text", text: "Sound chip capture not available" }] };
        }
        sc.startCapture();
        return {
            content: [{ type: "text", text: "Sound capture started. Run the emulator, then call stop_sound_capture." }],
        };
    },
);

tool(
    "stop_sound_capture",
    "Stop capturing SN76489 writes and return the log. Each entry has a cycle " +
        "timestamp and the byte value written. The values are decoded into " +
        "human-readable form (channel, tone/volume, value).",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        max_entries: z.number().default(500).describe("Maximum number of entries to return (most recent if exceeded)"),
    },
    async ({ session_id, max_entries }) => {
        const session = requireSession(session_id);
        const sc = session._soundChip;
        if (!sc || !sc.stopCapture) {
            return { content: [{ type: "text", text: "Sound chip capture not available" }] };
        }
        const writes = sc.stopCapture();
        const total = writes.length;

        // Decode SN76489 writes
        let latched = 0;
        const decoded = writes.slice(-max_entries).map((w) => {
            const v = w.value;
            let desc;
            if (v & 0x80) {
                // LATCH byte
                const ch = (v >> 5) & 3;
                const isVol = (v >> 4) & 1;
                const data = v & 0x0f;
                latched = v & 0x70;
                if (isVol) {
                    desc = `CH${ch} vol atten=${data} ${data === 15 ? "(silent)" : ""}`;
                } else if (ch === 3) {
                    desc = `Noise: ${data}`;
                } else {
                    desc = `CH${ch} tone lo=${data}`;
                }
            } else {
                // DATA byte
                const ch = (latched >> 5) & 3;
                const isVol = (latched >> 4) & 1;
                const data = v & 0x3f;
                const bit6 = (v >> 6) & 1;
                if (isVol) {
                    desc = `CH${ch} vol DATA=${data}`;
                } else {
                    desc = `CH${ch} tone hi=${data}${bit6 ? " [bit6=BASS]" : ""}`;
                }
            }
            return `${w.cycle}: 0x${v.toString(16).padStart(2, "0")} ${desc}`;
        });

        const header =
            total > max_entries ? `Showing last ${max_entries} of ${total} writes:\n` : `${total} writes captured:\n`;

        return { content: [{ type: "text", text: header + decoded.join("\n") }] };
    },
);

const BreakpointKinds = ["execute", "read", "write", "access", "brk", "undocumented", "irq", "nmi", "vsync", "line"];
const DefaultLogHits = 1000;
const MaxLoggedHits = 10000;

const ConditionHelp =
    "A condition is an expression over the registers A X Y S PC P, the flags C Z I D V N (1 or 0), `value` " +
    "and `old` (the byte read or written, and the byte a write replaces), with ?addr for a byte of memory " +
    "read without side effects. Numbers are &FF, $FF, 0xFF or decimal. Operators: || &&, then OR EOR AND " +
    "(or | ^ &), = == <> !=, < <= > >=, + -, and unary ! NOT - ?. As in BBC BASIC true is -1. " +
    "For example: A = &0D AND ?&70 <> 0, or ?PC = 169 && ?(PC+1) = 244.";

const BreakpointFieldParams = {
    bank: z
        .number()
        .int()
        .min(0)
        .max(15)
        .optional()
        .describe(
            "Only break while this sideways bank is paged in at &8000–&BFFF, to stop in one ROM " +
                "(12 to 15 on B-stock and B-MOS0.10)",
        ),
    end: z
        .number()
        .int()
        .min(0)
        .max(65535)
        .optional()
        .describe("The last address covered, to break on a range from address (execute, read, write or access)"),
    line: z.number().int().min(0).optional().describe("The TV line a 'line' breakpoint stops at"),
    condition: z.string().optional().describe(`Only act when this is true. ${ConditionHelp}`),
    hit_count: z.number().int().min(1).optional().describe("Act on this hit and every one after; 1 if not given"),
    action: z
        .enum(["stop", "log"])
        .optional()
        .describe("'stop' (the default) stops the run. 'log' records each hit for drain_breakpoint_log and runs on"),
    enabled: z.boolean().optional().describe("Whether the breakpoint acts; true if not given"),
};

/** A breakpoint as the MCP reports it, from jsbeeb's own names. */
function describeBreakpoint({ id, type, address, end, bank, line, condition, hitCount, action, enabled, hits }) {
    return {
        breakpoint_id: id,
        type,
        address,
        addressHex: address === undefined ? undefined : hexAddress(address),
        end,
        bank,
        line,
        condition,
        hit_count: hitCount,
        action,
        enabled,
        hits,
    };
}

/** The names jsbeeb's breakpoint calls take, for the fields the caller gave. */
function breakpointOptions({ bank, end, line, condition, hit_count, action, enabled }) {
    const options = { bank, end, line, condition, hitCount: hit_count, action, enabled };
    return Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));
}

tool(
    "set_breakpoint",
    "Set a persistent breakpoint. The breakpoint stays active across multiple " +
        "run_for_cycles calls until removed with clear_breakpoint. When a breakpoint " +
        "fires, run_for_cycles returns early and reports which breakpoint was hit. " +
        "Types: 'execute' (PC reaches address), 'read' (memory read), 'write' (memory write), " +
        "'access' (a read or a write), and the kinds with no address: 'brk' (before a BRK runs), " +
        "'undocumented' (before an undocumented opcode), 'irq' and 'nmi' (as the CPU takes one), " +
        "'vsync' (as vsync starts) and 'line' (as the beam reaches the TV line you give). " +
        "Give end for a range of addresses, condition to act only when an expression holds, and hit_count " +
        "to act from the Nth hit on. With action 'log' the breakpoint does not stop the run: it records " +
        "each hit (address, pc, and the value and old value of a write) for drain_breakpoint_log, " +
        "which is how to see every write to a range. " +
        "An address in &8000–&BFFF is in whichever sideways ROM is paged in; give bank to stop in one ROM only. " +
        `${ConditionHelp}`,
    {
        session_id: z.string().describe("Session ID from create_machine"),
        address: z
            .number()
            .int()
            .min(0)
            .max(65535)
            .optional()
            .describe(
                "Address to break on (0–65535); needed for execute, read, write and access, and not for the rest",
            ),
        type: z
            .enum(BreakpointKinds)
            .default("execute")
            .describe(
                "Breakpoint type: execute (PC), read, write, access (read or write), brk, undocumented, irq, nmi, vsync or line",
            ),
        ...BreakpointFieldParams,
    },
    async ({ session_id, address, type, ...fields }) => {
        const session = requireSession(session_id);
        const id = session.addBreakpoint(type, address, breakpointOptions(fields));
        const [breakpoint] = session.listBreakpoints().filter((candidate) => candidate.id === id);
        return { content: [{ type: "text", text: JSON.stringify(describeBreakpoint(breakpoint)) }] };
    },
);

tool(
    "list_breakpoints",
    "List this machine's breakpoints, each with its type, address or range, bank, condition, hit_count, " +
        "action, whether it is enabled, and hits, how many times it has been reached.",
    { session_id: z.string().describe("Session ID from create_machine") },
    async ({ session_id }) => {
        const session = requireSession(session_id);
        const breakpoints = session.listBreakpoints().map(describeBreakpoint);
        return { content: [{ type: "text", text: JSON.stringify({ breakpoints }) }] };
    },
);

tool(
    "update_breakpoint",
    "Change a breakpoint's bank, end, line, condition, hit_count, action or enabled, as set_breakpoint names " +
        "them, without setting it again: to switch one off and on, change a condition, or turn a stop into a log. " +
        "Fields you leave out keep their values.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        id: z.number().int().describe("Breakpoint ID from set_breakpoint or list_breakpoints"),
        ...BreakpointFieldParams,
    },
    async ({ session_id, id, ...fields }) => {
        const session = requireSession(session_id);
        session.updateBreakpoint(id, breakpointOptions(fields));
        const [breakpoint] = session.listBreakpoints().filter((candidate) => candidate.id === id);
        return { content: [{ type: "text", text: JSON.stringify(describeBreakpoint(breakpoint)) }] };
    },
);

tool(
    "drain_breakpoint_log",
    "Return the hits that breakpoints with action 'log' recorded since the last call, oldest first, and clear " +
        "them. Each hit has the breakpoint id, kind and access, the address, the pc of the instruction that made " +
        "the access, and for a read or write the value, and for a write also old, the byte it replaced. " +
        "dropped counts the hits beyond the first 10000 since the last call, which are not kept. " +
        "limit caps how many are returned here (1000 by default); any more than that are counted in omitted " +
        "and are gone, so raise limit or drain more often when a log is long.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        limit: z
            .number()
            .int()
            .min(1)
            .max(MaxLoggedHits)
            .default(DefaultLogHits)
            .describe(`The most hits to return (default ${DefaultLogHits}, at most ${MaxLoggedHits})`),
    },
    async ({ session_id, limit }) => {
        const session = requireSession(session_id);
        const { hits, dropped } = session.drainBreakpointLog();
        const returned = hits.slice(0, limit).map((hit) => ({
            ...hit,
            addressHex: hexAddress(hit.address),
            pcHex: hexAddress(hit.pc),
        }));
        const result = { hits: returned, dropped, omitted: hits.length - returned.length };
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
    },
);

tool(
    "clear_breakpoint",
    "Remove a previously set breakpoint by its ID, or pass id=0 to clear all breakpoints.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        id: z.number().describe("Breakpoint ID to remove (0 = clear all)"),
    },
    async ({ session_id, id }) => {
        const session = requireSession(session_id);
        if (id === 0) {
            session.clearBreakpoints();
            return { content: [{ type: "text", text: "All breakpoints cleared" }] };
        }
        session.removeBreakpoint(id);
        return { content: [{ type: "text", text: `Breakpoint ${id} removed` }] };
    },
);

// ---------------------------------------------------------------------------
// Replay debugging
// ---------------------------------------------------------------------------

// A snapshot is about 200KB (main RAM plus sideways RAM), 265KB with a tube's memory, so these cap a session's
// history near 45MB.
const MaxRecentSnapshots = 50;
const MaxHistorySeconds = 120;

const ReplayNote =
    "Replays the history the session keeps (see the history tool) from a snapshot before where it lands. " +
    "It replays text from type_input, but cannot go back past something no replay can repeat: a load_basic, a " +
    "disc or tape change, a write to a disc, a write_memory with bank or shadow, a read_memory of a device " +
    "register, or the cassette motor running, and an Econet or VDFS machine keeps no history; reset (hard) and " +
    "restore_state start the history afresh. While type_input is still typing (a breakpoint stopped it part way) " +
    "it refuses: run on to finish the text (after a restore_state, running on drops it instead), or " +
    "release_all_keys to drop it. When it cannot go back, " +
    "moved is false, refusal says why, and the machine is left as it was. A step back leaves breakpoint hits " +
    "cleared and the captured text as it was, counts no frames, and captures no sound writes.";

/** What a step back reports: where the machine landed, or why it stayed put. */
function stepBackResult(session, refusal) {
    if (refusal) return { content: [{ type: "text", text: JSON.stringify({ moved: false, refusal }) }] };
    const registers = registersWithCounters(session);
    const result = { moved: true, pcHex: hexAddress(registers.pc), registers };
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
}

function historyReport(session) {
    const { recent, seconds, snapshots, oldestCycle } = session.historyState();
    const report = { recent, seconds, snapshots };
    if (oldestCycle !== null) {
        const back = session.elapsedCycles - oldestCycle;
        report.reaches_back_cycles = back;
        report.reaches_back_seconds = cyclesToSeconds(session, back);
    }
    return report;
}

tool(
    "step_back",
    "Step the machine back one instruction, or with over back over the call the last instruction returned " +
        "from, or with to_cycle back to that cycle (an instruction's start, as who_wrote reports one). " +
        `${ReplayNote} Reports moved, and where it landed as read_registers does.`,
    {
        session_id: z.string().describe("Session ID from create_machine"),
        over: z.boolean().default(false).describe("Step back over the call the last instruction returned from"),
        to_cycle: z
            .number()
            .int()
            .min(0)
            .optional()
            .describe("Step back to this elapsed cycle instead, as who_wrote gives a write's cycle"),
    },
    async ({ session_id, over, to_cycle }) => {
        const session = requireSession(session_id);
        if (over && to_cycle !== undefined) throw new Error("Give over or to_cycle, not both");
        const refusal = to_cycle === undefined ? session.stepBack(over) : session.stepBackTo(to_cycle);
        return stepBackResult(session, refusal);
    },
);

tool(
    "step_back_out",
    "Step the machine back to the JSR, BRK or interrupt that entered the routine it is in, the reverse of " +
        `running to its RTS or RTI. ${ReplayNote}`,
    { session_id: z.string().describe("Session ID from create_machine") },
    async ({ session_id }) => {
        const session = requireSession(session_id);
        return stepBackResult(session, session.stepBackOut());
    },
);

tool(
    "reverse_continue",
    "Run the machine backwards to where it would have stopped at the newest hit of any breakpoint set with " +
        "set_breakpoint before now: before the instruction for an execute breakpoint, after the instruction " +
        "for a read or write. Running on from there does not stop at the same breakpoint " +
        `again. ${ReplayNote}`,
    { session_id: z.string().describe("Session ID from create_machine") },
    async ({ session_id }) => {
        const session = requireSession(session_id);
        return stepBackResult(session, session.reverseContinue());
    },
);

tool(
    "who_wrote",
    "Find the last write to a byte, as the machine pages it now, by replaying the history the session keeps, " +
        "newest first, and leaving the machine as it was. found says whether a write was found. A write reports " +
        "pc and pcHex, the instruction that wrote it (null when an input such as write_memory did), value, the " +
        "cycle it started at (step_back with to_cycle goes there), and cycles_ago and seconds_ago. With nothing " +
        "found, searched_cycles and why say how far back it looked and why it went no further; refusal says why " +
        "it could not search at all (no history, ROM, or something it cannot replay since the newest snapshot).",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        address: z.number().int().min(0).max(0xffff).describe("Address of the byte (0–65535)"),
    },
    async ({ session_id, address }) => {
        const session = requireSession(session_id);
        const searchedFor = { address, addressHex: hexAddress(address) };
        const { refusal, write, searched, stoppedBy } = session.whoWrote(address);
        let result;
        if (refusal) {
            result = { ...searchedFor, found: false, refusal };
        } else if (!write) {
            const why = stoppedBy ? `cannot go back past ${stoppedBy}` : "that is as far back as the history goes";
            result = { ...searchedFor, found: false, searched_cycles: searched, why };
        } else {
            const ago = session.elapsedCycles - write.cycle;
            result = {
                ...searchedFor,
                found: true,
                pc: write.pc,
                pcHex: write.pc === null ? null : hexAddress(write.pc),
                value: write.value,
                cycle: write.cycle,
                cycles_ago: ago,
                seconds_ago: cyclesToSeconds(session, ago),
            };
        }
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
    },
);

/** A traced instruction's text, disassembled from its bytes as they were when it ran. */
function tracedInstruction(cpu, { address, bytes }) {
    const reader = cpu.disassembler.reading((at) => {
        const offset = (at - address) & 0xffff;
        return offset < bytes.length ? bytes[offset] : cpu.peekmem(at);
    });
    return reader.disassemble(address, true)[0];
}

tool(
    "trace",
    "The last instructions the machine ran before now, and the IRQs and NMIs it took between them, oldest " +
        "first, found by replaying the history the session keeps and leaving the machine as it was. Each entry " +
        "has cycles_ago, addressHex, the instruction as it was when it ran (or 'IRQ taken', with addressHex " +
        "where it returns to), and A, X, Y, S and P as it began. Fewer than count come back only where the " +
        `history goes no further, and stopped_by then says why. ${ReplayNote}`,
    {
        session_id: z.string().describe("Session ID from create_machine"),
        count: z.number().int().min(1).max(TraceDepth).default(20).describe("How many entries to give"),
    },
    async ({ session_id, count }) => {
        const session = requireSession(session_id);
        const { refusal, entries, stoppedBy } = session.trace(count);
        if (refusal) return { content: [{ type: "text", text: JSON.stringify({ refusal }) }] };
        const cpu = session._machine.processor;
        const now = session.elapsedCycles;
        const trace = entries.map((entry) => ({
            cycles_ago: now - entry.cycle,
            addressHex: hexAddress(entry.address),
            instruction:
                entry.kind === "instruction" ? tracedInstruction(cpu, entry) : `${entry.kind.toUpperCase()} taken`,
            a: entry.a,
            x: entry.x,
            y: entry.y,
            s: entry.s,
            p: entry.p,
        }));
        const result = { entries: trace, ...(stoppedBy && { stopped_by: stoppedBy }) };
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
    },
);

tool(
    "history",
    "See, or set, how much history the session keeps for step_back, step_back_out, reverse_continue, " +
        `who_wrote and trace. Each machine starts keeping what the jsbeeb page keeps: ${PageHistory.recent} recent ` +
        `snapshots, at most one a frame, and ${PageHistory.seconds} more, at most one a second, each about ` +
        "130KB on a Master to 200KB on a B (65KB more with a tube); keeping them slows a run somewhat. An " +
        "Econet or VDFS machine keeps none, and refuses to start. Give recent or seconds to change it (both 0 turns " +
        "history off; a lone ring of 1 holds only the newest snapshot, which leaves a step back nothing to " +
        "start from), which forgets the history kept so far. Reports the sizes, how many snapshots there are, " +
        "and how far back the oldest reaches.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        recent: z
            .number()
            .int()
            .min(0)
            .max(MaxRecentSnapshots)
            .optional()
            .describe("Recent snapshots to keep, at most one a frame"),
        seconds: z
            .number()
            .int()
            .min(0)
            .max(MaxHistorySeconds)
            .optional()
            .describe("Snapshots to keep further back, at most one a second"),
    },
    async ({ session_id, recent, seconds }) => {
        const session = requireSession(session_id);
        if (recent !== undefined || seconds !== undefined) {
            const { econet, vdfs } = fittings.get(session);
            if ((econet || vdfs) && (recent || seconds)) {
                throw new Error(
                    `${econet ? "An Econet" : "A VDFS"} machine keeps no history, as no replay can repeat ` +
                        `the ${econet ? "network" : "folder"}`,
                );
            }
            const kept = session.historyState();
            session.keepHistory({ recent: recent ?? kept.recent, seconds: seconds ?? kept.seconds });
        }
        return { content: [{ type: "text", text: JSON.stringify(historyReport(session)) }] };
    },
);

// ---------------------------------------------------------------------------
// Code coverage tools
// ---------------------------------------------------------------------------

tool(
    "start_coverage",
    "Start recording which instructions the host CPU executes, and how often, as the machine runs under " +
        "any tool. Addresses in &8000–&BFFF are kept apart by the sideways bank paged in (and on a Master, " +
        "ANDY over &8000–&8FFF); HAZEL and shadow RAM count as the plain address. Recording never stops the " +
        "machine, and carries on across reset, boot_disc and restore_state. An instruction the machine is " +
        "stopped at has already been counted, even if stop_coverage comes before it runs. Use stop_coverage to " +
        "stop and get the summary. Starting again discards what was recorded so far.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
    },
    async ({ session_id }) => {
        const session = requireSession(session_id);
        const restarted = endCoverage(session) !== null;
        coverages.set(session, new Coverage(session));
        return { content: [{ type: "text", text: JSON.stringify({ recording: true, restarted }) }] };
    },
);

tool(
    "stop_coverage",
    "Stop recording coverage and summarise it: instructions_executed, unique_addresses, the stretches of " +
        "code executed (ranges, each from the first to the last instruction address run in it, with bank " +
        "(0–15, or 'andy') for &8000–&BFFF, the count of addresses and executions in it), and hot_spots, " +
        "the addresses run most often. Over max_ranges stretches, the busiest are kept; ranges_total says " +
        "how many there were.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        max_ranges: z.number().int().min(0).max(2000).default(100).describe("Most stretches of code to list"),
        max_hot_spots: z.number().int().min(0).max(500).default(20).describe("Most hot spot addresses to list"),
    },
    async ({ session_id, max_ranges, max_hot_spots }) => {
        const session = requireSession(session_id);
        const coverage = endCoverage(session);
        if (!coverage) throw new Error("No coverage is being recorded on this session. Call start_coverage first.");
        const summary = coverage.summary({ maxRanges: max_ranges, maxHotSpots: max_hot_spots });
        return { content: [{ type: "text", text: JSON.stringify(summary) }] };
    },
);

// ---------------------------------------------------------------------------
// State snapshot tools
// ---------------------------------------------------------------------------

tool(
    "save_state",
    "Snapshot the whole machine (CPU, RAM, sideways RAM, video, sound chip, " +
        "discs, tube) and keep it server-side under a state ID. Econet's file server is not in it, " +
        "so a machine restored from it may need to log on again. Booting is the " +
        "slow part of a session, so snapshotting once and restoring between " +
        "attempts is much cheaper than creating a machine for each one. The " +
        "snapshot itself never crosses this connection, only its ID.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        label: z
            .string()
            .max(MaxStateLabelLength)
            .default("")
            .describe("Optional note to identify this state in list_states"),
    },
    async ({ session_id, label }) => {
        const session = requireSession(session_id);
        // Refuse rather than evicting: a state is kept because something means to
        // restore it, so dropping the oldest to make room would break the caller
        // that is still holding its ID.
        if (states.size >= MaxSavedStates) {
            throw new Error(
                `Already holding ${states.size} saved states (the limit). ` +
                    "Free one with delete_state; list_states shows what is held.",
            );
        }
        const state_id = crypto.randomUUID();
        states.set(state_id, {
            model: session.modelName,
            fitted: fittings.get(session),
            label,
            saved_from: session_id,
            saved_at: new Date().toISOString(),
            snapshot: session.snapshot(),
        });
        return {
            content: [
                {
                    type: "text",
                    text: JSON.stringify({ state_id, model: session.modelName, fitted: fittings.get(session), label }),
                },
            ],
        };
    },
);

tool(
    "restore_state",
    "Put a session back to a state saved by save_state. Memory, registers and " +
        "the cycle count rewind; breakpoints and the frame counter carry on. A state " +
        "saved where an execute breakpoint or run_until_address stopped the machine runs on " +
        "past that instruction when next run; otherwise an execute breakpoint at the restored PC fires " +
        "(read and write breakpoints stop after their instruction has run). The " +
        "target session need not be the one the state was saved from, so a state " +
        "can be restored into several machines to run from the same start point, " +
        "but it must be the same model with the same OS (named as create_machine's os named it), tube, " +
        "Econet, station number, VideoNuLA, teletext adaptor and CPU multiplier, and serve a VDFS folder if " +
        "and only if the saved one did (the folder itself may differ); a restore puts VDFS back as a break " +
        "does, so *VDFS is needed again. " +
        "Sideways ROMs come with the state, replacing the target's own.",
    {
        session_id: z.string().describe("Session ID to restore into"),
        state_id: z.string().describe("State ID from save_state"),
    },
    async ({ session_id, state_id }) => {
        const session = requireSession(session_id);
        const saved = states.get(state_id);
        if (!saved) throw new Error(`No state with id "${state_id}". Call save_state first.`);
        // ROM layout and CPU type differ per model, so a state from one would
        // restore as nonsense into another.
        if (saved.model !== session.modelName) {
            throw new Error(
                `State "${state_id}" was saved from a ${saved.model}, ` +
                    `but session "${session_id}" is a ${session.modelName}.`,
            );
        }
        const fitted = fittings.get(session);
        const differences = Object.keys({ ...saved.fitted, ...fitted })
            .filter((key) => saved.fitted[key] !== fitted[key])
            .map((key) => `${key} ${fittedName(key, saved.fitted[key])} there, ${fittedName(key, fitted[key])} here`);
        if (differences.length) {
            throw new Error(
                `State "${state_id}" was saved from a machine fitted differently from session ` +
                    `"${session_id}": ${differences.join("; ")}.`,
            );
        }
        session.restore(saved.snapshot);
        const regs = session.registers();
        return {
            content: [
                {
                    type: "text",
                    text: JSON.stringify({
                        state_id,
                        model: saved.model,
                        label: saved.label,
                        pcHex: hexAddress(regs.pc),
                        frame_count: session.frameCount,
                    }),
                },
            ],
        };
    },
);

tool(
    "list_states",
    "List the states held by save_state, newest first.",
    {
        session_id: z.string().default("").describe("Only list states saved from this session (default: all)"),
    },
    async ({ session_id }) => {
        const listed = [...states.entries()]
            .filter(([, saved]) => !session_id || saved.saved_from === session_id)
            .map(([state_id, saved]) => ({
                state_id,
                model: saved.model,
                fitted: saved.fitted,
                label: saved.label,
                saved_from: saved.saved_from,
                saved_at: saved.saved_at,
            }))
            .sort((a, b) => b.saved_at.localeCompare(a.saved_at));
        return { content: [{ type: "text", text: JSON.stringify({ count: listed.length, states: listed }) }] };
    },
);

tool(
    "delete_state",
    "Discard a saved state and free the memory it holds. States outlive the " +
        "session they came from, so they are only freed when deleted.",
    {
        state_id: z.string().describe("State ID from save_state"),
    },
    async ({ state_id }) => {
        if (!states.delete(state_id)) throw new Error(`No state with id "${state_id}".`);
        return { content: [{ type: "text", text: `State ${state_id} deleted` }] };
    },
);

const GzipMagic = [0x1f, 0x8b];

tool(
    "save_snapshot_file",
    "Save the whole machine to a file in the format jsbeeb's web page saves and loads, so the page can carry " +
        "on from where this session is, or another session can with load_snapshot_file. A disc loaded by " +
        "image_ref is named by it, and one loaded by image_path is carried whole. The file holds no OS or ROMs " +
        "given to create_machine (os, bank_roms, extra_roms): the page keeps the ones it has. Not on the Atom.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        path: z
            .string()
            .describe("Absolute path to write the file to: one ending .gz is gzipped, as the page saves it (.json.gz)"),
    },
    async ({ session_id, path: filePath }) => {
        const session = requireSession(session_id);
        if (!isAbsolute(filePath)) throw new Error(`path must be an absolute path, not "${filePath}"`);
        const json = snapshotToJSON(session.saveSnapshot());
        const contents = filePath.endsWith(".gz") ? gzipSync(json) : Buffer.from(json);
        writeFileSync(filePath, contents);
        return {
            content: [
                {
                    type: "text",
                    text: JSON.stringify({ path: filePath, model: session.modelName, bytes: contents.length }),
                },
            ],
        };
    },
);

tool(
    "load_snapshot_file",
    "Put a session back to a file from save_snapshot_file or saved by jsbeeb's web page. The discs it names " +
        "are loaded first (a disc only the page can reach, such as one from its browser storage, must already " +
        "be in the drive), and the saved state goes over them. The file must come from the same model with the " +
        "same co-processor; the OS, which the file does not hold, and other fittings (Econet, VideoNuLA, " +
        "teletext adaptor) are not checked. The history " +
        "starts afresh, breakpoints carry on, and pending output is dropped. Not on the Atom.",
    {
        session_id: z.string().describe("Session ID to load into"),
        path: z.string().describe("Absolute path of the snapshot file, plain or gzipped (the page saves .json.gz)"),
    },
    async ({ session_id, path: filePath }) => {
        const session = requireSession(session_id);
        if (!isAbsolute(filePath)) throw new Error(`path must be an absolute path, not "${filePath}"`);
        const bytes = readFileSync(filePath);
        const isGzip = bytes[0] === GzipMagic[0] && bytes[1] === GzipMagic[1];
        await session.loadSnapshot(snapshotFromJSON((isGzip ? gunzipSync(bytes) : bytes).toString("utf8")));
        const regs = session.registers();
        return {
            content: [
                {
                    type: "text",
                    text: JSON.stringify({
                        path: filePath,
                        pcHex: hexAddress(regs.pc),
                        frame_count: session.frameCount,
                    }),
                },
            ],
        };
    },
);

// ---------------------------------------------------------------------------
// Tool: save_memory
// ---------------------------------------------------------------------------

tool(
    "save_memory",
    "Save a range of the BBC Micro's memory to a file on the host filesystem. " +
        "Much faster than multiple read_memory calls for large dumps. Reports paging as read_memory does, " +
        "and takes bank or shadow the same way.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        address: z.number().int().min(0).max(65535).describe("Start address (0–65535)"),
        length: z.number().int().min(1).max(65536).describe("Number of bytes to save"),
        path: z.string().describe("Absolute path to write the file to"),
        ...PagingParams,
    },
    async ({ session_id, address, length, path: filePath, bank, shadow }) => {
        const session = requireSession(session_id);
        writeFileSync(filePath, Uint8Array.from(session.readMemory(address, length, { bank, shadow })));
        return {
            content: [
                {
                    type: "text",
                    text: JSON.stringify({
                        saved: length,
                        address,
                        addressHex: `0x${address.toString(16).toUpperCase()}`,
                        path: filePath,
                        paging: pagingReport(session, { bank, shadow }),
                    }),
                },
            ],
        };
    },
);

// ---------------------------------------------------------------------------
// Tool: disassemble
// ---------------------------------------------------------------------------

tool(
    "disassemble",
    "Disassemble 6502 machine code from the BBC Micro's memory. " +
        "Returns assembly listing with addresses, hex bytes, and mnemonics.",
    {
        session_id: z.string().describe("Session ID from create_machine"),
        address: z.number().min(0).max(65535).describe("Start address (0–65535)"),
        count: z.number().min(1).max(200).default(20).describe("Number of instructions to disassemble"),
    },
    async ({ session_id, address, count }) => {
        const session = requireSession(session_id);
        const cpu = session._machine.processor;
        const dis = cpu.disassembler;
        const lines = [];
        let addr = address;
        for (let i = 0; i < count && addr <= 0xffff; i++) {
            const [text, nextAddr] = dis.disassemble(addr, true);
            const bytes = [];
            for (let b = addr; b < nextAddr; b++) bytes.push(cpu.peekmem(b));
            const hex = bytes.map((b) => b.toString(16).padStart(2, "0")).join(" ");
            lines.push(`${addr.toString(16).padStart(4, "0").toUpperCase()}  ${hex.padEnd(8)}  ${text}`);
            addr = nextAddr;
        }
        return { content: [{ type: "text", text: lines.join("\n") }] };
    },
);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatHexDump(startAddr, bytes) {
    const lines = [];
    for (let i = 0; i < bytes.length; i += 16) {
        const chunk = bytes.slice(i, i + 16);
        const addr = (startAddr + i).toString(16).toUpperCase().padStart(4, "0");
        const hex = chunk.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join(" ");
        const ascii = chunk.map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : ".")).join("");
        lines.push(`${addr}  ${hex.padEnd(47)}  |${ascii}|`);
    }
    return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Start server
// ---------------------------------------------------------------------------

async function main() {
    const transport = new StdioServerTransport();
    await server.connect(transport);
}

main().catch((err) => {
    console.error("Failed to start jsbeeb MCP server:", err);
    process.exit(1);
});
