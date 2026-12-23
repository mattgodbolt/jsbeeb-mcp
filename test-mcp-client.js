/**
 * End-to-end MCP client test for the jsbeeb MCP server.
 * Starts the server as a subprocess and talks to it over the real stdio transport.
 *
 * Run with: node test-mcp-client.js
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { findModel } from "jsbeeb";
import sharp from "sharp";
import { writeFileSync, readFileSync, unlinkSync, mkdtempSync, rmSync, existsSync } from "fs";
import { crc32 } from "zlib";
import { tmpdir } from "os";
import { resolve, dirname, join } from "path";
import { fileURLToPath, pathToFileURL } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let passed = 0;
let failed = 0;

function ok(label, value) {
    if (value) {
        console.log(`  ✅ ${label}`);
        passed++;
    } else {
        console.error(`  ❌ ${label}`);
        failed++;
    }
}

function textContent(result) {
    return result.content.find((c) => c.type === "text")?.text ?? "";
}

function rangeHolds(range, address) {
    return parseInt(range.startHex, 16) <= address && address <= parseInt(range.endHex, 16);
}

function imageContent(result) {
    return result.content.find((c) => c.type === "image");
}

/** The CFS block checksum, high byte first as the tape holds it. */
function cfsCrc(bytes) {
    let crc = 0;
    for (const byte of bytes) {
        crc ^= byte << 8;
        for (let bit = 0; bit < 8; bit++)
            crc = crc & 0x8000 ? (((crc ^ 0x0810) << 1) | 1) & 0xffff : (crc << 1) & 0xffff;
    }
    return [crc >> 8, crc & 0xff];
}

function uefChunk(id, data) {
    return [id & 0xff, id >> 8, data.length & 0xff, data.length >> 8, 0, 0, ...data];
}

/** A UEF tape holding `program` as the one block of a BASIC file called `name`. */
function basicTape(name, program) {
    const lastBlockFlag = 0x80;
    const header = [
        ...Buffer.from(name),
        0,
        0x00,
        0x19,
        0xff,
        0xff, // load address
        0x23,
        0x80,
        0xff,
        0xff, // execution address
        0,
        0, // block number
        program.length & 0xff,
        program.length >> 8,
        lastBlockFlag,
        0,
        0,
        0,
        0,
    ];
    const block = [0x2a, ...header, ...cfsCrc(header), ...program, ...cfsCrc(program)];
    const carrierTone = uefChunk(0x110, [0xdc, 0x05]);
    return Uint8Array.from([
        ...Buffer.from("UEF File!\0"),
        10,
        0,
        ...carrierTone,
        ...uefChunk(0x100, block),
        ...carrierTone,
    ]);
}

/** A zip holding `data` as `name`, stored uncompressed. */
function storedZip(name, data) {
    const u16 = (n) => [n & 0xff, n >> 8];
    const u32 = (n) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24];
    const nameBytes = [...Buffer.from(name)];
    const sizes = [...u32(crc32(data)), ...u32(data.length), ...u32(data.length)];
    const local = [
        ...u32(0x04034b50),
        ...u16(10),
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        ...sizes,
        ...u16(nameBytes.length),
        0,
        0,
        ...nameBytes,
    ];
    const central = [
        ...u32(0x02014b50),
        ...u16(10),
        ...u16(10),
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        ...sizes,
        ...u16(nameBytes.length),
        ...Array(16).fill(0),
        ...nameBytes,
    ];
    const centralStart = local.length + data.length;
    const end = [
        ...u32(0x06054b50),
        0,
        0,
        0,
        0,
        ...u16(1),
        ...u16(1),
        ...u32(central.length),
        ...u32(centralStart),
        0,
        0,
    ];
    return Uint8Array.from([...local, ...data, ...central, ...end]);
}

async function callTool(client, name, args) {
    const result = await client.callTool({ name, arguments: args });
    if (result.isError) throw new Error(`Tool ${name} returned error: ${JSON.stringify(result.content)}`);
    return result;
}

// ---------------------------------------------------------------------------
// Main test
// ---------------------------------------------------------------------------

async function main() {
    console.log("Starting jsbeeb MCP server...");
    const transport = new StdioClientTransport({
        command: "node",
        args: [resolve(__dirname, "server.js")],
        cwd: resolve(__dirname, ".."),
    });

    const client = new Client({ name: "jsbeeb-test-client", version: "0.0.1" });
    // The transport reports each stdout line that is not a JSON-RPC message here, then carries on.
    const transportErrors = [];
    client.onerror = (err) => transportErrors.push(err.message);
    await client.connect(transport);
    console.log("Connected.\n");

    // --- List tools ---
    console.log("--- list tools ---");
    const { tools } = await client.listTools();
    const toolNames = tools.map((t) => t.name);
    console.log("Tools:", toolNames.join(", "));
    ok("has create_machine", toolNames.includes("create_machine"));
    ok("has run_basic", toolNames.includes("run_basic"));
    ok("has load_disc", toolNames.includes("load_disc"));
    ok("has screenshot", toolNames.includes("screenshot"));
    ok("has read_memory", toolNames.includes("read_memory"));
    ok("has write_memory", toolNames.includes("write_memory"));
    ok("has read_registers", toolNames.includes("read_registers"));
    ok("has key_down", toolNames.includes("key_down"));
    ok("has key_up", toolNames.includes("key_up"));
    ok("has reset", toolNames.includes("reset"));
    ok("has boot_disc", toolNames.includes("boot_disc"));
    ok("has run_disc", toolNames.includes("run_disc"));
    ok("has run_frames", toolNames.includes("run_frames"));
    ok("has load_tape", toolNames.includes("load_tape"));
    ok("has flush_keyboard_buffer", toolNames.includes("flush_keyboard_buffer"));
    ok("has run_until_address", toolNames.includes("run_until_address"));
    ok("has start_coverage", toolNames.includes("start_coverage"));
    ok("has stop_coverage", toolNames.includes("stop_coverage"));
    for (const name of ["step_back", "step_back_out", "reverse_continue", "who_wrote", "trace", "history"]) {
        ok(`has ${name}`, toolNames.includes(name));
    }

    // Every model create_machine offers must be one jsbeeb actually knows, or the
    // client is invited to pick a name that fails deep inside MachineSession.
    const advertisedModels = tools.find((t) => t.name === "create_machine")?.inputSchema?.properties?.model?.enum ?? [];
    ok("create_machine advertises models", advertisedModels.length > 0);
    const unknownModels = advertisedModels.filter((m) => findModel(m) === null);
    const modelLabel = unknownModels.length ? `unknown: ${unknownModels.join(", ")}` : "none unknown";
    ok(`all ${advertisedModels.length} advertised models exist (${modelLabel})`, unknownModels.length === 0);

    // --- One-shot run_basic ---
    console.log("\n--- run_basic (one-shot) ---");
    const rb = await callTool(client, "run_basic", {
        source: '10 PRINT "MCP WORKS"\n20 PRINT 6*7\n',
        screenshot: true,
    });
    const rbText = textContent(rb);
    const rbParsed = JSON.parse(rbText);
    console.log("screenText:", JSON.stringify(rbParsed.output.screenText));
    ok("output contains MCP WORKS", rbParsed.output.screenText.includes("MCP WORKS"));
    ok("output contains 42", rbParsed.output.screenText.includes("42"));
    const rbImg = imageContent(rb);
    ok("got a screenshot image", !!rbImg);
    ok("image is PNG (base64)", rbImg?.data?.length > 100);
    if (rbImg) {
        const screenshotPath = resolve(__dirname, "mcp-test-screenshot.png");
        writeFileSync(screenshotPath, Buffer.from(rbImg.data, "base64"));
        console.log(`  Screenshot saved to ${screenshotPath}`);
    }

    // --- Session-based workflow ---
    console.log("\n--- session workflow ---");
    const createResult = await callTool(client, "create_machine", { model: "B-DFS1.2" });
    const { session_id, boot_output } = JSON.parse(textContent(createResult));
    console.log("Session:", session_id);
    console.log("Boot text:", JSON.stringify(boot_output.screenText));
    ok("got session_id", !!session_id);
    ok("boot output has BBC Computer", boot_output.screenText.includes("BBC Computer"));
    ok("boot output has BASIC", boot_output.screenText.includes("BASIC"));

    // load_basic
    await callTool(client, "load_basic", {
        session_id,
        source: "10 FOR I=1 TO 3\n20 PRINT I*I\n30 NEXT I\n",
    });

    // type + run
    await callTool(client, "type_input", { session_id, text: "RUN" });
    const runResult = await callTool(client, "run_until_prompt", { session_id });
    const runOutput = JSON.parse(textContent(runResult));
    console.log("Run output:", JSON.stringify(runOutput.screenText));
    ok("output has 1", runOutput.screenText.includes("1"));
    ok("output has 4", runOutput.screenText.includes("4"));
    ok("output has 9", runOutput.screenText.includes("9"));

    // read_memory (zero page)
    const memResult = await callTool(client, "read_memory", { session_id, address: 0, length: 16 });
    const mem = JSON.parse(textContent(memResult));
    ok("got 16 bytes", mem.bytes.length === 16);
    ok("has hex dump", mem.hexDump.includes("0000"));

    // write + read back
    await callTool(client, "write_memory", { session_id, address: 0x700, bytes: [0xde, 0xad, 0xbe, 0xef] });
    const mem2 = await callTool(client, "read_memory", { session_id, address: 0x700, length: 4 });
    const mem2data = JSON.parse(textContent(mem2));
    ok("write_memory round-trips", JSON.stringify(mem2data.bytes) === JSON.stringify([0xde, 0xad, 0xbe, 0xef]));

    // paged memory: a read says which bank it saw, and can be pointed at another
    ok("read_memory reports the bank paged in", typeof mem2data.paging?.romsel === "number");
    ok("and no ACCCON on a BBC B", mem2data.paging.acccon === undefined);
    const readBank = async (bank) =>
        JSON.parse(
            textContent(await callTool(client, "read_memory", { session_id, address: 0x8000, length: 3, bank })),
        );
    await callTool(client, "write_memory", { session_id, address: 0x8000, bytes: [1, 2, 3], bank: 4 });
    await callTool(client, "write_memory", { session_id, address: 0x8000, bytes: [7, 8, 9], bank: 5 });
    const bank4 = await readBank(4);
    ok("a sideways RAM bank reads back what was written to it", JSON.stringify(bank4.bytes) === "[1,2,3]");
    ok("and another bank holds its own", JSON.stringify((await readBank(5)).bytes) === "[7,8,9]");
    ok("the read says which bank it used", bank4.paging.bank === 4);
    const pagedBack = JSON.parse(
        textContent(await callTool(client, "read_memory", { session_id, address: 0x8000, length: 3 })),
    );
    ok("the machine's own bank is paged back afterwards", pagedBack.paging.romsel === mem2data.paging.romsel);
    const noShadow = await client.callTool({
        name: "read_memory",
        arguments: { session_id, address: 0x3000, length: 1, shadow: true },
    });
    ok("a BBC B has no shadow RAM to read", noShadow.isError === true);
    const savePath = resolve(tmpdir(), `jsbeeb-mcp-test-${process.pid}.bin`);
    const saveArgs = { session_id, address: 0x8000, length: 3, path: savePath, bank: 5 };
    const saved = JSON.parse(textContent(await callTool(client, "save_memory", saveArgs)));
    ok("save_memory writes the bank asked for", JSON.stringify([...readFileSync(savePath)]) === "[7,8,9]");
    ok("and reports it", saved.paging.bank === 5 && saved.saved === 3);
    unlinkSync(savePath);

    // read_registers
    const regsResult = await callTool(client, "read_registers", { session_id });
    const regs = JSON.parse(textContent(regsResult));
    ok("has PC register", typeof regs.pc === "number");
    ok("has pcHex", regs.pcHex.startsWith("0x"));
    ok(
        "has the status register as a byte",
        Number.isInteger(regs.p) && regs.pHex === `0x${regs.p.toString(16).toUpperCase().padStart(2, "0")}`,
    );

    // inspect_hardware
    const inspect = async (args) => JSON.parse(textContent(await callTool(client, "inspect_hardware", args)));
    const hardware = await inspect({ session_id });
    ok("inspect_hardware gives both VIAs", typeof hardware.sysvia?.ddrb === "number" && !!hardware.uservia);
    const sysvia = await inspect({ session_id, device: "sysvia" });
    ok("inspect_hardware gives one device by name", sysvia.ddrb === hardware.sysvia.ddrb && !("uservia" in sysvia));
    const unknownDevice = await client.callTool({
        name: "inspect_hardware",
        arguments: { session_id, device: "nonesuch" },
    });
    ok(
        "inspect_hardware refuses an unknown device, naming the real ones",
        unknownDevice.isError === true && /sysvia/.test(textContent(unknownDevice)),
    );

    // Timer 1's flag, with its interrupt disabled so that nothing clears it, is what reading T1CL would clear.
    const Ier = 0xfe4e;
    const Timer1Flag = 0x40;
    await callTool(client, "write_memory", { session_id, address: Ier, bytes: [Timer1Flag] });
    await callTool(client, "run_for_cycles", { session_id, cycles: 30000 });
    const t1Flagged = await inspect({ session_id, device: "sysvia" });
    ok("inspect_hardware setup: timer 1's flag is set", (t1Flagged.ifr & Timer1Flag) !== 0);
    const t1FlaggedAgain = await inspect({ session_id, device: "sysvia" });
    ok(
        "inspect_hardware leaves interrupt flags alone",
        (t1FlaggedAgain.ifr & Timer1Flag) !== 0 && t1FlaggedAgain.ifr === t1Flagged.ifr,
    );
    await callTool(client, "write_memory", { session_id, address: Ier, bytes: [0x80 | Timer1Flag] });

    // Which devices there are depends on the machine.
    const master = JSON.parse(textContent(await callTool(client, "create_machine", { model: "Master" })));
    const masterHardware = await inspect({ session_id: master.session_id });
    ok("inspect_hardware gives a Master its CMOS", !!masterHardware.cmos && !!masterHardware.paging);
    ok("inspect_hardware gives a Model B no CMOS", !("cmos" in hardware));
    await callTool(client, "destroy_machine", { session_id: master.session_id });

    // screenshot
    const ssResult = await callTool(client, "screenshot", { session_id, active_only: true });
    const ssImg = imageContent(ssResult);
    ok("screenshot returns image", !!ssImg);
    ok("screenshot is base64 PNG", ssImg?.data?.length > 100);
    const ssFrame = JSON.parse(textContent(ssResult)).frame_count;
    ok("screenshot reports a frame count", typeof ssFrame === "number");

    // run_frames — the first step lands on a frame boundary (it collects
    // whatever was left of the frame in progress), so measure from the second.
    const alignResult = await callTool(client, "run_frames", { session_id });
    const baseFrame = JSON.parse(textContent(alignResult)).frame_count;
    ok("run_frames picks up where screenshot left off", baseFrame === ssFrame + 1);

    const framesResult = await callTool(client, "run_frames", { session_id, count: 3 });
    const frames = JSON.parse(textContent(framesResult));
    console.log("run_frames:", JSON.stringify({ ...frames, output: undefined }));
    ok("run_frames runs the frames asked for", frames.frames_run === 3 && frames.completed === true);
    ok("run_frames steps whole frames", Math.abs(frames.cycles_run - 3 * 40000) <= 16);
    ok("run_frames advances the frame count", frames.frame_count === baseFrame + 3);
    const ssAfter = await callTool(client, "screenshot", { session_id, active_only: true });
    ok("screenshot agrees with run_frames", JSON.parse(textContent(ssAfter)).frame_count === frames.frame_count);

    // read_registers carries the same counter
    const regsWithFrame = JSON.parse(textContent(await callTool(client, "read_registers", { session_id })));
    ok("read_registers reports the frame count", regsWithFrame.frame_count === frames.frame_count);
    ok("read_registers reports elapsed cycles", regsWithFrame.elapsed_cycles > 0);

    // load_disc
    const discPath = resolve(__dirname, "examples/hello.ssd");
    const ldResult = await callTool(client, "load_disc", { session_id, image_path: discPath });
    const loaded = JSON.parse(textContent(ldResult));
    ok("load_disc names the disc", loaded.disc.endsWith("hello.ssd") && loaded.drive === 0);

    await callTool(client, "type_input", { session_id, text: "*RUN hello" });
    const discRun = await callTool(client, "run_until_prompt", { session_id });
    const discOutput = JSON.parse(textContent(discRun));
    console.log("Disc run output:", JSON.stringify(discOutput.screenText));
    ok("disc program output correct", discOutput.screenText.includes("HELLO FROM BEEBASM"));

    // load_disc by reference, into the other drive
    const byRef = await callTool(client, "load_disc", {
        session_id,
        image_ref: pathToFileURL(discPath).href,
        drive: 1,
    });
    ok("load_disc takes a URL into drive 1", JSON.parse(textContent(byRef)).drive === 1);
    await callTool(client, "type_input", { session_id, text: "*RUN :1.hello" });
    const drive1Run = JSON.parse(textContent(await callTool(client, "run_until_prompt", { session_id })));
    ok("the disc in drive 1 runs", drive1Run.screenText.includes("HELLO FROM BEEBASM"));
    const bothGiven = await client.callTool({
        name: "load_disc",
        arguments: { session_id, image_path: discPath, image_ref: pathToFileURL(discPath).href },
    });
    ok("load_disc refuses a path and a reference together", bothGiven.isError === true);

    // destroy
    const destroyResult = await callTool(client, "destroy_machine", { session_id });
    ok("destroy succeeds", textContent(destroyResult).includes("destroyed"));

    // --- key_down / key_up ---
    console.log("\n--- key_down / key_up ---");
    const createResult2 = await callTool(client, "create_machine", { model: "B-DFS1.2" });
    const { session_id: sid2 } = JSON.parse(textContent(createResult2));

    // Press 'A' via key_down, run cycles, release, then press RETURN to flush the line.
    // Use clear=false on intermediate run_for_cycles so output accumulates.
    const kdResult = JSON.parse(textContent(await callTool(client, "key_down", { session_id: sid2, key: "A" })));
    ok("key_down reports the matrix key that went down", kdResult.pressed?.[0]?.name === "A");
    ok("with the internal key number a name maps to", kdResult.pressed?.[0]?.internal === 0x41);
    await callTool(client, "run_for_cycles", { session_id: sid2, cycles: 200000, clear: false });
    await callTool(client, "key_up", { session_id: sid2, key: "A" });
    // Press RETURN to flush the line — VDU capture buffers printable chars until CR/LF
    await callTool(client, "key_down", { session_id: sid2, key: "RETURN" });
    await callTool(client, "run_for_cycles", { session_id: sid2, cycles: 200000, clear: false });
    await callTool(client, "key_up", { session_id: sid2, key: "RETURN" });
    // Now run until the BASIC prompt returns and check for the 'A'
    const keyOutput = await callTool(client, "run_until_prompt", { session_id: sid2 });
    const keyText = JSON.parse(textContent(keyOutput));
    console.log("key_down output:", JSON.stringify(keyText.screenText));
    ok("key_down produced character", keyText.screenText.includes("A"));

    // --- reset ---
    console.log("\n--- reset ---");
    const resetResult = await callTool(client, "reset", { session_id: sid2, hard: true });
    const resetParsed = JSON.parse(textContent(resetResult));
    ok("reset returns success", resetParsed.reset === true);
    // After reset, run until prompt and check for BBC Computer banner
    const postReset = await callTool(client, "run_until_prompt", { session_id: sid2 });
    const postResetText = JSON.parse(textContent(postReset));
    console.log("Post-reset output:", JSON.stringify(postResetText.screenText));
    ok("reset reboots machine", postResetText.screenText.includes("BBC Computer"));

    // --- reset with autoboot ---
    console.log("\n--- reset with autoboot (after loading disc) ---");
    const discPathBoot = resolve(__dirname, "examples/hello.ssd");
    await callTool(client, "load_disc", { session_id: sid2, image_path: discPathBoot });
    const autobootResult = await callTool(client, "reset", { session_id: sid2, hard: true, autoboot: true });
    const autobootParsed = JSON.parse(textContent(autobootResult));
    ok("autoboot confirms", autobootParsed.autoboot === true);
    // Run until the disc program finishes and we're back at the prompt
    const autobootRun = await callTool(client, "run_until_prompt", { session_id: sid2 });
    const autobootOutput = JSON.parse(textContent(autobootRun));
    console.log("Autoboot output:", JSON.stringify(autobootOutput.screenText));
    ok("autoboot ran disc", autobootOutput.screenText.includes("HELLO FROM BEEBASM"));

    // --- breakpoints ---
    console.log("\n--- breakpoints ---");
    const runFor = async (cycles) =>
        JSON.parse(textContent(await callTool(client, "run_for_cycles", { session_id: sid2, cycles })));
    const registersOf = async () =>
        JSON.parse(textContent(await callTool(client, "read_registers", { session_id: sid2 })));

    // IRQ1V is entered every interrupt, so a breakpoint on it fires within a frame.
    const irq1v = JSON.parse(
        textContent(await callTool(client, "read_memory", { session_id: sid2, address: 0x204, length: 2 })),
    );
    const irqAddress = irq1v.bytes[0] | (irq1v.bytes[1] << 8);
    const setBreakpoint = async (address) =>
        JSON.parse(textContent(await callTool(client, "set_breakpoint", { session_id: sid2, address })));
    const bpResult = await setBreakpoint(irqAddress);
    ok("set_breakpoint returns an id", bpResult.breakpoint_id > 0);

    // Three runs in a row from the breakpoint: each must move on and stop at the next interrupt.
    const sweep = [];
    for (let i = 0; i < 3; i++) {
        const before = (await registersOf()).elapsed_cycles;
        const run = await runFor(600000);
        sweep.push({ ...run, actual: (await registersOf()).elapsed_cycles - before });
    }
    console.log("sweep:", JSON.stringify(sweep.map(({ cycles_run, actual }) => ({ cycles_run, actual }))));
    ok(
        "each run stops at the breakpoint",
        sweep.every((r) => r.breakpoint?.id === bpResult.breakpoint_id && r.completed === false),
    );
    ok(
        "each run says why it stopped",
        sweep.every((r) => r.stopped_reason === "breakpoint"),
    );
    ok(
        "each run from the breakpoint moves on",
        sweep.every((r) => r.cycles_run > 0),
    );
    ok(
        "cycles_run is the count run, not requested",
        sweep.every((r) => r.cycles_run === r.actual),
    );
    ok(
        "a stopped run reports fewer cycles than asked",
        sweep.every((r) => r.cycles_run < 600000),
    );
    ok(
        "registers carry the cycle counter",
        sweep.every((r) => typeof r.registers.elapsed_cycles === "number"),
    );
    ok(
        "registers stop at the breakpoint",
        sweep.every((r) => r.registers.pc === irqAddress),
    );

    // A hit during type_input is reported by type_input itself, and the next run carries on.
    await callTool(client, "clear_breakpoint", { session_id: sid2, id: 0 });
    const oswrch = await setBreakpoint(0xffee);
    const typedX = JSON.parse(textContent(await callTool(client, "type_input", { session_id: sid2, text: "X" })));
    ok("a hit during type_input is reported by it", typedX.stopped_reason === "breakpoint");
    ok("and names the breakpoint", typedX.breakpoint?.id === oswrch.breakpoint_id && typedX.completed === false);
    const onward = await runFor(1000);
    ok("the next run carries on", onward.cycles_run > 0 && onward.stopped_reason !== "pending_breakpoint");
    await callTool(client, "clear_breakpoint", { session_id: sid2, id: 0 });
    const noBreakpoint = await runFor(1000);
    ok("a run with no breakpoint completes", noBreakpoint.completed === true && noBreakpoint.breakpoint === undefined);
    // A stop leaves no unspent budget behind: the run after it is the length asked for, within an instruction.
    ok("the run after a breakpoint stop runs only what was asked", Math.abs(noBreakpoint.cycles_run - 1000) <= 16);

    // --- keyboard state / interrupted typing ---
    console.log("\n--- keyboard state ---");
    const keyboard = async () =>
        JSON.parse(textContent(await callTool(client, "keyboard_state", { session_id: sid2 })));
    const releaseAll = async () =>
        JSON.parse(textContent(await callTool(client, "release_all_keys", { session_id: sid2 })));

    await releaseAll();
    const quiet = await keyboard();
    ok("a released keyboard reports nothing held", quiet.held_keys.length === 0 && quiet.typing_pending === false);

    await callTool(client, "key_down", { session_id: sid2, key: "A" });
    const holdingA = await keyboard();
    console.log("held:", JSON.stringify(holdingA.held_keys));
    ok(
        "a held key is reported by name",
        holdingA.held_keys.some((k) => k.name === "A"),
    );
    ok(
        "with its internal key number and INKEY number",
        holdingA.held_keys.some((k) => k.internal === 0x41 && k.inkey === -66),
    );
    const releasedA = await releaseAll();
    ok(
        "release_all_keys says what it released",
        releasedA.released.some((k) => k.name === "A"),
    );
    ok("and that no typing was pending", releasedA.cancelled_typing === false);
    ok("and leaves nothing held", (await keyboard()).held_keys.length === 0);

    // A breakpoint part way through type_input leaves the typist holding the keyboard.
    const echo = await setBreakpoint(0xffee);
    const typed = JSON.parse(textContent(await callTool(client, "type_input", { session_id: sid2, text: "X" })));
    ok("type_input reports the breakpoint that cut it short", typed.breakpoint?.id === echo.breakpoint_id);
    ok("and that it did not finish", typed.completed === false);
    ok("keyboard_state shows the typing pending", (await keyboard()).typing_pending === true);
    const refused = await client.callTool({ name: "key_down", arguments: { session_id: sid2, key: "SHIFT" } });
    ok("key_down refuses while typing is pending", refused.isError === true);
    ok("and says how to recover", textContent(refused).includes("release_all_keys"));
    await callTool(client, "clear_breakpoint", { session_id: sid2, id: 0 });

    // boot_disc drops the pending typing itself, so SHIFT really is down at the reset.
    const bootWhileTyping = JSON.parse(
        textContent(await callTool(client, "boot_disc", { session_id: sid2, image_path: discPathBoot })),
    );
    ok("boot_disc drops the pending typing", bootWhileTyping.cancelled_typing === true);
    ok(
        "and the MOS asked for the boot and drive 0 started",
        bootWhileTyping.boot_requested === true && bootWhileTyping.drive_started === true,
    );
    const bootedWhileTyping = JSON.parse(textContent(await callTool(client, "run_until_prompt", { session_id: sid2 })));
    ok("so the disc autoboots", bootedWhileTyping.screenText.includes("HELLO FROM BEEBASM"));
    const afterBoot = await keyboard();
    ok("and the keyboard is clear afterwards", afterBoot.held_keys.length === 0 && afterBoot.typing_pending === false);

    // --- keys by number ---
    console.log("\n--- keys by number ---");
    const pressAndRelease = async (selector) => {
        const down = JSON.parse(textContent(await callTool(client, "key_down", { session_id: sid2, ...selector })));
        await callTool(client, "run_for_cycles", { session_id: sid2, cycles: 200000, clear: false });
        const up = JSON.parse(textContent(await callTool(client, "key_up", { session_id: sid2, ...selector })));
        await callTool(client, "run_for_cycles", { session_id: sid2, cycles: 200000, clear: false });
        return { down, up };
    };
    const byInternal = await pressAndRelease({ internal: 66 });
    ok("a key pressed by internal number is named", byInternal.down.pressed[0]?.name === "X");
    ok("and released by it", byInternal.up.released[0]?.name === "X");
    const byInkey = await pressAndRelease({ inkey: -67 });
    ok("a key pressed by INKEY number is named", byInkey.down.pressed[0]?.name === "X");
    const byMatrix = await pressAndRelease({ col: 1, row: 4 });
    ok("a key pressed by matrix position is named", byMatrix.down.pressed[0]?.name === "A");
    const byBeebName = await pressAndRelease({ key: "COLON_STAR" });
    ok("a key pressed by the machine's own name is that key", byBeebName.down.pressed[0]?.name === "COLON_STAR");
    await pressAndRelease({ key: "K1" });
    await pressAndRelease({ key: "RETURN" });
    const numbered = JSON.parse(textContent(await callTool(client, "run_until_prompt", { session_id: sid2 })));
    console.log("typed by number:", JSON.stringify(numbered.screenText));
    ok("the keys reached BASIC", numbered.screenText.includes("XXA:1"));

    const hostName = await client.callTool({ name: "key_down", arguments: { session_id: sid2, key: "QUOTE" } });
    ok("a host keyboard's name for a key is refused", hostName.isError === true);
    ok("and the refusal lists the machine's names", textContent(hostName).includes("COLON_STAR"));
    const inherited = await client.callTool({
        name: "key_down",
        arguments: { session_id: sid2, key: "constructor" },
    });
    ok("a name the table only inherits is refused too", inherited.isError === true);

    const noKey = await client.callTool({ name: "key_down", arguments: { session_id: sid2 } });
    ok("key_down needs a key", noKey.isError === true);
    const twoKeys = await client.callTool({
        name: "key_down",
        arguments: { session_id: sid2, key: "A", internal: 66 },
    });
    ok("but only one", twoKeys.isError === true);
    const halfMatrix = await client.callTool({ name: "key_down", arguments: { session_id: sid2, col: 1 } });
    ok("and col needs row", halfMatrix.isError === true);
    const farInkey = await client.callTool({ name: "key_down", arguments: { session_id: sid2, inkey: -1000 } });
    ok("and an INKEY number must name a matrix key", farInkey.isError === true);
    ok("nothing is left held after the refusals", (await keyboard()).held_keys.length === 0);

    await callTool(client, "destroy_machine", { session_id: sid2 });

    // --- breakpoint options, the log, list and update ---
    console.log("\n--- breakpoint options ---");
    const bpSession = JSON.parse(
        textContent(await callTool(client, "create_machine", { model: "B-DFS1.2" })),
    ).session_id;
    const bp = async (name, args) =>
        JSON.parse(textContent(await callTool(client, name, { session_id: bpSession, ...args })));
    const typeBasic = async (text) => {
        await callTool(client, "type_input", { session_id: bpSession, text });
        return JSON.parse(textContent(await callTool(client, "run_until_prompt", { session_id: bpSession })));
    };
    const ScratchStart = 0x900;
    const ScratchEnd = 0x903;
    const ScratchWrites = (values) =>
        values.map(([offset, value]) => `?&${(ScratchStart + offset).toString(16)}=${value}`).join(":");

    // A log of writes to a range, which does not stop the run.
    const logged = await bp("set_breakpoint", {
        type: "write",
        address: ScratchStart,
        end: ScratchEnd,
        action: "log",
    });
    ok("set_breakpoint reports a range and its action", logged.end === ScratchEnd && logged.action === "log");
    const loggedRun = await typeBasic(
        ScratchWrites([
            [0, 5],
            [2, 7],
        ]),
    );
    ok("a logging breakpoint does not stop the run", !loggedRun.breakpoint && loggedRun.screenText !== undefined);
    const log = await bp("drain_breakpoint_log", {});
    ok("the log has both writes, oldest first", log.hits.length === 2 && log.omitted === 0 && log.dropped === 0);
    ok(
        "a logged write gives its address, value and the byte it replaced",
        log.hits[0].address === ScratchStart &&
            log.hits[0].value === 5 &&
            typeof log.hits[0].old === "number" &&
            log.hits[1].address === ScratchStart + 2 &&
            log.hits[1].value === 7 &&
            log.hits[0].addressHex === "0x0900",
    );
    ok("draining empties the log", (await bp("drain_breakpoint_log", {})).hits.length === 0);

    // limit keeps the first hits and counts the rest as omitted.
    await typeBasic(
        ScratchWrites([
            [0, 1],
            [1, 2],
            [2, 3],
            [3, 4],
        ]),
    );
    const limited = await bp("drain_breakpoint_log", { limit: 2 });
    ok("limit returns only that many hits", limited.hits.length === 2 && limited.omitted === 2);

    // list_breakpoints and update_breakpoint.
    const bpList = (await bp("list_breakpoints", {})).breakpoints;
    ok(
        "list_breakpoints counts the hits",
        bpList.length === 1 && bpList[0].breakpoint_id === logged.breakpoint_id && bpList[0].hits >= 6,
    );
    const hitsBefore = bpList[0].hits;
    const disabled = await bp("update_breakpoint", { id: logged.breakpoint_id, enabled: false });
    ok("update_breakpoint disables a breakpoint", disabled.enabled === false);
    await typeBasic(ScratchWrites([[0, 9]]));
    ok("a disabled breakpoint logs nothing", (await bp("drain_breakpoint_log", {})).hits.length === 0);
    await bp("update_breakpoint", { id: logged.breakpoint_id, enabled: true });
    ok("and counts nothing", (await bp("list_breakpoints", {})).breakpoints[0].hits === hitsBefore);
    await callTool(client, "clear_breakpoint", { session_id: bpSession, id: 0 });
    ok("clear_breakpoint empties the list", (await bp("list_breakpoints", {})).breakpoints.length === 0);

    // A condition on the value written.
    await bp("set_breakpoint", {
        type: "write",
        address: ScratchStart,
        action: "log",
        condition: "value = 9",
    });
    await typeBasic(
        ScratchWrites([
            [0, 5],
            [0, 9],
            [0, 5],
        ]),
    );
    const conditional = await bp("drain_breakpoint_log", {});
    ok(
        "a condition logs only the writes it holds for",
        conditional.hits.length === 1 && conditional.hits[0].value === 9,
    );
    await callTool(client, "clear_breakpoint", { session_id: bpSession, id: 0 });

    // hit_count acts from the Nth hit on.
    await bp("set_breakpoint", {
        type: "write",
        address: ScratchStart,
        end: ScratchEnd,
        action: "log",
        hit_count: 2,
    });
    await typeBasic(
        ScratchWrites([
            [0, 1],
            [1, 2],
            [2, 3],
        ]),
    );
    const counted = await bp("drain_breakpoint_log", {});
    ok("hit_count acts from that hit on", counted.hits.length === 2 && counted.hits[0].address === ScratchStart + 1);
    await callTool(client, "clear_breakpoint", { session_id: bpSession, id: 0 });

    // A kind with no address.
    const vsync = await bp("set_breakpoint", { type: "vsync", action: "log" });
    ok("a vsync breakpoint needs no address", vsync.address === undefined && vsync.type === "vsync");
    await callTool(client, "run_frames", { session_id: bpSession, count: 3 });
    const vsyncs = await bp("drain_breakpoint_log", {});
    ok("and logs each vsync", vsyncs.hits.length >= 2 && vsyncs.hits.every((hit) => hit.kind === "vsync"));
    await callTool(client, "clear_breakpoint", { session_id: bpSession, id: 0 });

    // jsbeeb's own refusals reach the caller.
    const noAddress = await client.callTool({
        name: "set_breakpoint",
        arguments: { session_id: bpSession, type: "write" },
    });
    ok("a write breakpoint without an address is refused", noAddress.isError === true);
    const fractionalAddress = await client.callTool({
        name: "set_breakpoint",
        arguments: { session_id: bpSession, type: "write", address: 2304.5 },
    });
    ok("a fractional address is refused", fractionalAddress.isError === true);
    const addressedEvent = await client.callTool({
        name: "set_breakpoint",
        arguments: { session_id: bpSession, type: "brk", address: 0x900 },
    });
    ok("a brk breakpoint with an address is refused", addressedEvent.isError === true);
    const badCondition = await client.callTool({
        name: "set_breakpoint",
        arguments: { session_id: bpSession, address: 0x900, condition: "A = " },
    });
    ok("a condition that does not parse is refused", badCondition.isError === true);
    ok("and leaves no breakpoint behind", (await bp("list_breakpoints", {})).breakpoints.length === 0);
    const unknownId = await client.callTool({
        name: "update_breakpoint",
        arguments: { session_id: bpSession, id: 9999, enabled: false },
    });
    ok("updating an unknown breakpoint is refused", unknownId.isError === true);

    await callTool(client, "destroy_machine", { session_id: bpSession });

    // --- boot_disc ---
    console.log("\n--- boot_disc ---");
    const createResult3 = await callTool(client, "create_machine", { model: "B-DFS1.2" });
    const { session_id: sid3 } = JSON.parse(textContent(createResult3));
    const bootDiscResult = await callTool(client, "boot_disc", {
        session_id: sid3,
        image_path: resolve(__dirname, "examples/hello.ssd"),
    });
    const bootDiscParsed = JSON.parse(textContent(bootDiscResult));
    ok("boot_disc confirms", bootDiscParsed.booting === true);
    ok("boot_disc loaded disc", bootDiscParsed.disc.endsWith("hello.ssd"));
    ok("boot_disc stops once drive 0 starts", bootDiscParsed.drive_started && bootDiscParsed.frames_held > 0);
    // Run until prompt to verify the disc actually booted
    const bootDiscRun = await callTool(client, "run_until_prompt", { session_id: sid3 });
    const bootDiscOutput = JSON.parse(textContent(bootDiscRun));
    console.log("boot_disc output:", JSON.stringify(bootDiscOutput.screenText));
    ok("boot_disc ran disc", bootDiscOutput.screenText.includes("HELLO FROM BEEBASM"));
    await callTool(client, "destroy_machine", { session_id: sid3 });

    // --- save_state / restore_state ---
    console.log("\n--- save_state / restore_state ---");
    const createResult4 = await callTool(client, "create_machine", { model: "B-DFS1.2" });
    const { session_id: sid4 } = JSON.parse(textContent(createResult4));

    async function runBasicLine(session_id, line) {
        await callTool(client, "type_input", { session_id, text: line });
        return JSON.parse(textContent(await callTool(client, "run_until_prompt", { session_id }))).screenText;
    }

    await runBasicLine(sid4, "A%=42");
    const saveResult = await callTool(client, "save_state", { session_id: sid4, label: "A% is 42" });
    const { state_id } = JSON.parse(textContent(saveResult));
    ok("save_state returns a state_id", !!state_id);

    await runBasicLine(sid4, "A%=99");
    ok("machine moved on after the save", (await runBasicLine(sid4, "PRINT A%")).includes("99"));

    await callTool(client, "restore_state", { session_id: sid4, state_id });
    const restored = await runBasicLine(sid4, "PRINT A%");
    console.log("After restore:", JSON.stringify(restored));
    ok("restore_state rewinds memory", restored.includes("42") && !restored.includes("99"));

    const listed = JSON.parse(textContent(await callTool(client, "list_states", { session_id: sid4 })));
    ok(
        "list_states finds the state",
        listed.states.some((s) => s.state_id === state_id),
    );
    ok("list_states keeps the label", listed.states[0].label === "A% is 42");

    // A state can seed a second machine, so long as it is the same model, fitted the same way.
    const createResult5 = await callTool(client, "create_machine", { model: "B-DFS1.2" });
    const { session_id: sid5 } = JSON.parse(textContent(createResult5));
    await callTool(client, "restore_state", { session_id: sid5, state_id });
    ok("state restores into another session", (await runBasicLine(sid5, "PRINT A%")).includes("42"));

    const masterResult = await callTool(client, "create_machine", { model: "Master" });
    const { session_id: masterSid } = JSON.parse(textContent(masterResult));
    const crossModel = await client.callTool({
        name: "restore_state",
        arguments: { session_id: masterSid, state_id },
    });
    ok("restoring across models is refused", crossModel.isError === true);

    // shadow RAM on the Master, apart from main RAM
    const shadowArgs = (shadow) => ({ session_id: masterSid, address: 0x3000, shadow });
    await callTool(client, "write_memory", { ...shadowArgs(true), bytes: [10, 20] });
    await callTool(client, "write_memory", { ...shadowArgs(false), bytes: [30, 40] });
    const readShadow = async (shadow) =>
        JSON.parse(textContent(await callTool(client, "read_memory", { ...shadowArgs(shadow), length: 2 })));
    const shadowRead = await readShadow(true);
    ok("shadow RAM reads back apart from main", JSON.stringify(shadowRead.bytes) === "[10,20]");
    ok("and main apart from shadow", JSON.stringify((await readShadow(false)).bytes) === "[30,40]");
    ok("a Master reports ACCCON", typeof shadowRead.paging.acccon === "number" && shadowRead.paging.shadow === true);

    const numpad = JSON.parse(
        textContent(await callTool(client, "key_down", { session_id: masterSid, key: "NUMPAD7" })),
    );
    ok("a Master presses a numpad key by name", numpad.pressed[0]?.name === "NUMPAD7");
    await callTool(client, "key_up", { session_id: masterSid, key: "NUMPAD7" });

    const overLongLabel = await client.callTool({
        name: "save_state",
        arguments: { session_id: sid4, label: "x".repeat(500) },
    });
    ok("save_state rejects an over-long label", overLongLabel.isError === true);

    await callTool(client, "delete_state", { state_id });
    const afterDelete = JSON.parse(textContent(await callTool(client, "list_states", {})));
    ok("delete_state removes it", !afterDelete.states.some((s) => s.state_id === state_id));

    // --- page snapshot files ---
    console.log("\n--- save_snapshot_file / load_snapshot_file ---");
    const snapshotDir = mkdtempSync(join(tmpdir(), "jsbeeb-mcp-snapshot-"));
    const snapshotPath = join(snapshotDir, "a-is-42.json");
    await runBasicLine(sid4, "A%=42");
    const savedPlain = JSON.parse(
        textContent(await callTool(client, "save_snapshot_file", { session_id: sid4, path: snapshotPath })),
    );
    ok(
        "save_snapshot_file writes the page's format",
        JSON.parse(readFileSync(snapshotPath, "utf8")).format === "jsbeeb-snapshot",
    );
    await runBasicLine(sid4, "A%=99");
    await callTool(client, "load_snapshot_file", { session_id: sid5, path: snapshotPath });
    ok("load_snapshot_file puts the saved machine back", (await runBasicLine(sid5, "PRINT A%")).includes("42"));
    const gzippedPath = join(snapshotDir, "a-is-42.json.gz");
    const savedGzipped = JSON.parse(
        textContent(await callTool(client, "save_snapshot_file", { session_id: sid5, path: gzippedPath })),
    );
    ok(
        "save_snapshot_file reports the bytes it wrote, plain or gzipped",
        [savedPlain, savedGzipped].every(({ path, bytes }) => bytes === readFileSync(path).length),
    );
    await runBasicLine(sid5, "A%=7");
    await callTool(client, "load_snapshot_file", { session_id: sid5, path: gzippedPath });
    ok(
        "a .gz path gives the page's gzipped file, which loads back",
        readFileSync(gzippedPath)[0] === 0x1f && (await runBasicLine(sid5, "PRINT A%")).includes("42"),
    );
    const fileIntoMaster = await client.callTool({
        name: "load_snapshot_file",
        arguments: { session_id: masterSid, path: snapshotPath },
    });
    ok("a B's snapshot file will not load into a Master", fileIntoMaster.isError === true);
    const otherFittingSid = JSON.parse(
        textContent(await callTool(client, "create_machine", { video_nula: true })),
    ).session_id;
    const fileIntoNula = await client.callTool({
        name: "load_snapshot_file",
        arguments: { session_id: otherFittingSid, path: snapshotPath },
    });
    ok(
        "nor into a B with another fitting",
        fileIntoNula.isError === true && /videoNula/.test(textContent(fileIntoNula)),
    );
    await callTool(client, "destroy_machine", { session_id: otherFittingSid });
    rmSync(snapshotDir, { recursive: true });

    // --- sound ---
    console.log("\n--- sound tools ---");
    await callTool(client, "start_sound_capture", { session_id: sid4 });
    await runBasicLine(sid4, "SOUND 1,-15,100,1");
    const soundLog = textContent(await callTool(client, "stop_sound_capture", { session_id: sid4 }));
    ok("a sound capture logs what SOUND wrote", /tone lo=/.test(soundLog));
    const soundState = textContent(await callTool(client, "read_sound_state", { session_id: sid4 }));
    ok("read_sound_state gives the chip's channels", /CH0: tone=\d+/.test(soundState));

    // --- a Master's VDU driver ---
    console.log("\n--- memory in a Master's VDU driver ---");
    await runBasicLine(masterSid, "MODE 128");
    const ldaImmediate = 0xa9;
    await callTool(client, "write_memory", { ...shadowArgs(true), bytes: [ldaImmediate, 0x55] });
    await callTool(client, "write_memory", { ...shadowArgs(false), bytes: [ldaImmediate, 0x11] });
    await callTool(client, "set_breakpoint", {
        session_id: masterSid,
        type: "execute",
        address: 0xc000,
        end: 0xddff,
    });
    const intoDriver = JSON.parse(
        textContent(await callTool(client, "type_input", { session_id: masterSid, text: "VDU65" })),
    );
    const seenByDriver = JSON.parse(
        textContent(await callTool(client, "read_memory", { session_id: masterSid, address: 0x3000, length: 2 })),
    );
    const listing = textContent(
        await callTool(client, "disassemble", { session_id: masterSid, address: 0x3000, count: 1 }),
    );
    ok(
        "read_memory shows the driver's memory, and disassemble the program's",
        intoDriver.stopped_reason === "breakpoint" && seenByDriver.bytes[1] === 0x55 && listing.includes("LDA #$11"),
    );
    ok("read_memory's shadow is kept to there too", (await readShadow(false)).bytes[1] === 0x11);

    for (const id of [sid4, sid5, masterSid]) await callTool(client, "destroy_machine", { session_id: id });

    // --- CMOS ---
    console.log("\n--- cmos ---");
    const CmosByte = 45;
    const cmosSid = JSON.parse(
        textContent(
            await callTool(client, "create_machine", {
                model: "Master",
                cmos: [
                    { byte: CmosByte, value: 0x11 },
                    { byte: CmosByte, value: 0xa5 },
                ],
            }),
        ),
    ).session_id;
    // OSBYTE 161 reads a CMOS byte into Y.
    const cmosRead = await runBasicLine(cmosSid, `A%=161:X%=${CmosByte}:PRINT ~(USR&FFF4 AND &FF0000) DIV &10000`);
    ok("cmos sets a Master's CMOS byte before it starts, to the last value given for it", cmosRead.includes("A5"));
    await callTool(client, "destroy_machine", { session_id: cmosSid });
    for (const [label, model, byte, reason] of [
        ["a B, which has no CMOS, refuses cmos", "B-DFS1.2", CmosByte, "has no CMOS RAM or EEPROM"],
        ["an Atom, which has no CMOS, refuses cmos", "Atom", CmosByte, "has no CMOS RAM or EEPROM"],
        ["a Master refuses CMOS byte 50", "Master", 50, "There is no CMOS byte 50; they are 0 to 49"],
        ["a Compact refuses EEPROM byte 128", "MasterCompact", 128, "There is no CMOS byte 128; they are 0 to 127"],
    ]) {
        const refused = await client.callTool({
            name: "create_machine",
            arguments: { model, cmos: [{ byte, value: 0 }] },
        });
        ok(`${label}, saying why`, refused.isError === true && textContent(refused).includes(reason));
    }
    // Byte 5 holds the default language ROM's bank in its top nibble (the filing system's, 9, in the bottom).
    const languageSid = JSON.parse(
        textContent(
            await callTool(client, "create_machine", {
                model: "Master",
                bank_roms: [{ bank: 8, rom: "BASIC.ROM" }],
                cmos: [{ byte: 5, value: 0x89 }],
            }),
        ),
    ).session_id;
    ok(
        "a Master boots the language in the bank its CMOS names",
        (await runBasicLine(languageSid, 'PRINT "BANK";?&F4')).includes("BANK8"),
    );
    await callTool(client, "destroy_machine", { session_id: languageSid });
    // Byte 10 holds the default screen mode in its bottom 3 bits: the Compact's default &F7 is mode 7.
    const compact = JSON.parse(
        textContent(
            await callTool(client, "create_machine", { model: "MasterCompact", cmos: [{ byte: 10, value: 0xf3 }] }),
        ),
    );
    ok("a Master Compact boots to BASIC", compact.boot_output.screenText.includes("BASIC"));
    // OSBYTE 135 gives the current screen mode in Y.
    ok(
        "in the mode its EEPROM was given",
        (await runBasicLine(compact.session_id, 'A%=135:PRINT "MODE";(USR&FFF4 AND &FF0000) DIV &10000')).includes(
            "MODE3",
        ),
    );
    ok("and *STATUS shows that mode", /Mode +3\n/.test(await runBasicLine(compact.session_id, "*STATUS")));
    await callTool(client, "destroy_machine", { session_id: compact.session_id });

    // --- Creating a machine without waiting for its prompt ---
    console.log("\n--- wait_for_prompt ---");
    const unbooted = JSON.parse(textContent(await callTool(client, "create_machine", { wait_for_prompt: false })));
    ok("without waiting, create_machine reports no boot output", !("boot_output" in unbooted));
    const unbootedRegs = JSON.parse(
        textContent(await callTool(client, "read_registers", { session_id: unbooted.session_id })),
    );
    const powerOnVector = JSON.parse(
        textContent(
            await callTool(client, "read_memory", { session_id: unbooted.session_id, address: 0xfffc, length: 2 }),
        ),
    ).bytes;
    ok(
        "and leaves the machine at power-on, at the reset vector",
        unbootedRegs.pc === (powerOnVector[0] | (powerOnVector[1] << 8)),
    );
    const unbootedPrompt = JSON.parse(
        textContent(await callTool(client, "run_until_prompt", { session_id: unbooted.session_id })),
    );
    ok(
        "run_until_prompt then takes it through the boot, banner and all",
        unbootedPrompt.screenText.includes("BBC Computer") && unbootedPrompt.screenText.includes("BASIC"),
    );
    await callTool(client, "destroy_machine", { session_id: unbooted.session_id });
    const shortBoot = await client.callTool({ name: "create_machine", arguments: { boot_timeout_secs: 0.01 } });
    ok(
        "a machine that reaches no prompt in time fails, pointing at wait_for_prompt",
        shortBoot.isError === true &&
            textContent(shortBoot).includes("reached no prompt in 0.01 emulated seconds") &&
            textContent(shortBoot).includes("wait_for_prompt false"),
    );
    const noTimeout = await client.callTool({ name: "create_machine", arguments: { boot_timeout_secs: 0 } });
    ok("a boot timeout of no time is refused", noTimeout.isError === true);

    // --- Another OS ---
    // Each image given is one jsbeeb ships with its banner and its ROMs' titles changed, so that what loads can be
    // told from what the model would load anyway.
    console.log("\n--- os ---");
    const osFolder = mkdtempSync(join(tmpdir(), "jsbeeb-mcp-os-"));
    const RomBankBytes = 16384;
    const RomTitleOffset = 9;
    const Changed = "X".charCodeAt(0);
    const fileRef = (name, bytes) => {
        const file = join(osFolder, name);
        writeFileSync(file, bytes);
        return pathToFileURL(file).href;
    };
    // The model's OS image changed, and its bank ROMs, numbered from the first bank the image fills.
    function changedOs(modelName, banner) {
        const romFile = new URL(`../public/roms/${findModel(modelName).os[0]}`, import.meta.resolve("jsbeeb"));
        const image = Uint8Array.from(readFileSync(romFile));
        image[Buffer.from(image.subarray(0, RomBankBytes)).indexOf(banner)] = Changed;
        const firstBank = 16 - (image.length / RomBankBytes - 1);
        const banks = [];
        for (let bank = firstBank; bank < 16; bank++) {
            const rom = image.subarray((bank - firstBank + 1) * RomBankBytes, (bank - firstBank + 2) * RomBankBytes);
            rom[RomTitleOffset] = Changed;
            banks.push({ bank, rom });
        }
        return { image, os: image.subarray(0, RomBankBytes), banks, banner: `X${banner.slice(1)}` };
    }
    const changedMaster = changedOs("Master", "Acorn MOS");
    const masterOs = fileRef("mos320.rom", changedMaster.os);
    const masterBankRoms = changedMaster.banks.map(({ bank, rom }) => ({ bank, rom: fileRef(`bank${bank}.rom`, rom) }));
    const osMaster = JSON.parse(
        textContent(
            await callTool(client, "create_machine", { model: "Master", os: masterOs, bank_roms: masterBankRoms }),
        ),
    );
    ok(
        "a Master boots a 16K OS given, with its bank ROMs given",
        osMaster.boot_output.screenText.includes(changedMaster.banner) &&
            osMaster.boot_output.screenText.includes("XASIC"),
    );
    ok("which holds its utilities ROM in bank 15", (await romTitle(osMaster.session_id, 15, 8)) === "XERMINAL");
    ok("and reports its idle address", osMaster.idle_address === 0xe7e6);

    const changedCompact = changedOs("MasterCompact", "Acorn MOS");
    const osCompact = JSON.parse(
        textContent(
            await callTool(client, "create_machine", {
                model: "MasterCompact",
                os: fileRef("mos510.rom", changedCompact.image),
            }),
        ),
    );
    ok(
        "a Compact boots a whole 64K image given",
        osCompact.boot_output.screenText.includes(changedCompact.banner) &&
            osCompact.boot_output.screenText.includes("XASIC"),
    );
    ok("which fills its banks", (await romTitle(osCompact.session_id, 13, 10)) === "Xcorn ADFS");
    ok("and reports its idle address", osCompact.idle_address === 0xe916);
    await callTool(client, "destroy_machine", { session_id: osCompact.session_id });
    const compactOsOnMaster = JSON.parse(
        textContent(
            await callTool(client, "create_machine", {
                model: "Master",
                os: fileRef("mos510-16k.rom", changedCompact.os),
                wait_for_prompt: false,
            }),
        ),
    );
    ok("the idle address is found in the OS given, not the model's", compactOsOnMaster.idle_address === 0xe916);
    await callTool(client, "destroy_machine", { session_id: compactOsOnMaster.session_id });

    // A fitting's ROM goes in the highest bank left after those bank_roms names, so the utilities ROM keeps bank 15.
    const fittedOs = { model: "Master", os: masterOs, bank_roms: masterBankRoms, wait_for_prompt: false };
    const anfsAround = JSON.parse(textContent(await callTool(client, "create_machine", { ...fittedOs, econet: true })));
    ok(
        "with Econet, ANFS fits around a 16K OS's bank ROMs, in bank 8",
        (await romTitle(anfsAround.session_id, 15, 8)) === "XERMINAL" &&
            (await romTitle(anfsAround.session_id, 8, 8)) === "Acorn AN",
    );
    await callTool(client, "destroy_machine", { session_id: anfsAround.session_id });
    const anfsNamed = JSON.parse(
        textContent(
            await callTool(client, "create_machine", {
                ...fittedOs,
                econet: true,
                bank_roms: [...masterBankRoms, { bank: 3, rom: "master/anfs-4.25.rom" }],
            }),
        ),
    );
    ok(
        "unless bank_roms names its file for a bank itself",
        (await romTitle(anfsNamed.session_id, 3, 8)) === "Acorn AN" &&
            (await romTitle(anfsNamed.session_id, 8, 8)) !== "Acorn AN",
    );
    await callTool(client, "destroy_machine", { session_id: anfsNamed.session_id });
    const vdfsOsFolder = mkdtempSync(join(tmpdir(), "jsbeeb-mcp-os-vdfs-"));
    const vdfsAround = JSON.parse(
        textContent(await callTool(client, "create_machine", { ...fittedOs, vdfs_folder: vdfsOsFolder })),
    );
    ok(
        "and so does VDFS",
        (await romTitle(vdfsAround.session_id, 15, 8)) === "XERMINAL" &&
            (await romTitle(vdfsAround.session_id, 8, 4)) === "VDFS",
    );
    await callTool(client, "destroy_machine", { session_id: vdfsAround.session_id });
    rmSync(vdfsOsFolder, { recursive: true, force: true });

    // A state keeps no OS, so it restores only into a machine given the same one.
    const { state_id: osState, fitted: osFitted } = JSON.parse(
        textContent(await callTool(client, "save_state", { session_id: osMaster.session_id })),
    );
    const [osListed] = JSON.parse(
        textContent(await callTool(client, "list_states", { session_id: osMaster.session_id })),
    ).states;
    ok(
        "save_state and list_states give the os among the fittings",
        osFitted.os === masterOs && osListed.fitted.os === masterOs,
    );
    const plainMaster = JSON.parse(textContent(await callTool(client, "create_machine", { model: "Master" })));
    const intoPlainOs = await client.callTool({
        name: "restore_state",
        arguments: { session_id: plainMaster.session_id, state_id: osState },
    });
    ok(
        "a state from a machine given an OS will not restore into one with the model's",
        intoPlainOs.isError === true && textContent(intoPlainOs).includes(`os ${masterOs} there, the model's own here`),
    );
    await callTool(client, "destroy_machine", { session_id: plainMaster.session_id });
    const sameOs = JSON.parse(
        textContent(
            await callTool(client, "create_machine", {
                model: "Master",
                os: masterOs,
                bank_roms: masterBankRoms,
                wait_for_prompt: false,
            }),
        ),
    );
    await callTool(client, "restore_state", { session_id: sameOs.session_id, state_id: osState });
    ok("but restores into one given the same", (await runBasicLine(sameOs.session_id, "PRINT 6*7")).includes("42"));
    await callTool(client, "delete_state", { state_id: osState });
    await callTool(client, "destroy_machine", { session_id: sameOs.session_id });

    await callTool(client, "reset", { session_id: osMaster.session_id, hard: true });
    const afterReset = JSON.parse(
        textContent(await callTool(client, "run_until_prompt", { session_id: osMaster.session_id })),
    );
    ok("a power-on reset boots the OS given again", afterReset.screenText.includes(changedMaster.banner));
    await callTool(client, "destroy_machine", { session_id: osMaster.session_id });

    // BASIC's language entry, which the MOS runs on the way to the prompt, before it waits for a key.
    const BasicEntry = 0x8000;
    const bootCycles = async (args) => {
        const { session_id, idle_address } = JSON.parse(textContent(await callTool(client, "create_machine", args)));
        const { elapsed_cycles } = JSON.parse(textContent(await callTool(client, "read_registers", { session_id })));
        await callTool(client, "destroy_machine", { session_id });
        return { idle_address, elapsed_cycles };
    };
    const toPrompt = await bootCycles({ model: "Master" });
    const toBasic = await bootCycles({ model: "Master", idle_address: BasicEntry });
    ok(
        "idle_address is where create_machine waits, ending the boot sooner",
        toPrompt.idle_address === 0xe7e6 &&
            toBasic.idle_address === BasicEntry &&
            toBasic.elapsed_cycles < toPrompt.elapsed_cycles,
    );

    const bOs = changedOs("B-DFS1.2", "BBC Computer");
    const bOsRef = fileRef("os12.rom", bOs.os);
    const noIdle = await client.callTool({ name: "create_machine", arguments: { os: bOsRef } });
    ok(
        "a B's OS has no idle address to find, which create_machine says at once",
        noIdle.isError === true &&
            textContent(noIdle).includes("Can't find where the OS waits for a key") &&
            textContent(noIdle).includes("idle_address"),
    );
    const bGiven = JSON.parse(
        textContent(await callTool(client, "create_machine", { os: bOsRef, idle_address: 0xe581 })),
    );
    ok("given its idle address, a B boots the OS given", bGiven.boot_output.screenText.includes(bOs.banner));
    await callTool(client, "destroy_machine", { session_id: bGiven.session_id });
    const bUnbooted = JSON.parse(
        textContent(await callTool(client, "create_machine", { os: bOsRef, wait_for_prompt: false })),
    );
    ok("without waiting, it makes the machine, knowing no idle address", !("idle_address" in bUnbooted));
    const noIdlePrompt = await client.callTool({
        name: "run_until_prompt",
        arguments: { session_id: bUnbooted.session_id },
    });
    ok(
        "and run_until_prompt on it fails at once",
        noIdlePrompt.isError === true && textContent(noIdlePrompt).includes("Can't find where the OS waits for a key"),
    );

    // The one-shot tools build the same machines.
    const oneShot = async (name, args) => {
        const result = await client.callTool({ name, arguments: { screenshot: false, ...args } });
        return result.isError ? { error: textContent(result) } : JSON.parse(textContent(result)).output;
    };
    const bannerAt = 0xc000 + Buffer.from(changedMaster.os).indexOf(changedMaster.banner);
    const onMasterOs = await oneShot("run_basic", {
        source: `10 *FX200,3\n20 PRINT ?&258\n30 PRINT CHR$(?&${bannerAt.toString(16).toUpperCase()})\n`,
        model: "Master",
        os: masterOs,
        bank_roms: masterBankRoms,
    });
    ok("run_basic runs on an OS and bank ROMs given", /\b3\s+X\b/.test(onMasterOs.screenText));
    const onTube = await oneShot("run_basic", { source: "10 PRINT 1\n", tube: true });
    ok("run_basic refuses a second processor", onTube.error?.includes("second processor"));
    const discOnMaster = await oneShot("run_disc", {
        image_path: resolve(__dirname, "examples/hello.ssd"),
        model: "Master",
        os: masterOs,
        bank_roms: masterBankRoms,
        timeout_secs: 10,
    });
    ok("run_disc boots a Master OS given", discOnMaster.screenText?.includes(changedMaster.banner));
    const noIdleOneShot = await oneShot("run_basic", { source: "10 PRINT 1\n", os: bOsRef });
    ok("run_basic says at once that a B's OS needs idle_address", noIdleOneShot.error?.includes("idle_address"));
    const bOneShot = await oneShot("run_basic", { source: "10 PRINT 6*7\n", os: bOsRef, idle_address: 0xe581 });
    ok("and runs on it once given one", bOneShot.screenText?.includes("42"));
    const atomFitted = await oneShot("run_basic", { source: "10 PRINT 1\n", model: "Atom", econet: true });
    ok("run_basic refuses what the model cannot take", atomFitted.error?.includes("The Atom has no Econet"));
    const oneShotFolder = mkdtempSync(join(tmpdir(), "jsbeeb-mcp-oneshot-vdfs-"));
    await oneShot("run_basic", { source: "10 *VDFS\n20 *SAVE KEPT 1900 +10\n", vdfs_folder: oneShotFolder });
    ok("what run_basic saves to vdfs_folder is in it afterwards", existsSync(join(oneShotFolder, "KEPT")));
    rmSync(oneShotFolder, { recursive: true, force: true });
    await callTool(client, "destroy_machine", { session_id: bUnbooted.session_id });

    const atomOs = await client.callTool({ name: "create_machine", arguments: { model: "Atom", os: bOsRef } });
    ok("the Atom refuses os", atomOs.isError === true && textContent(atomOs).includes("cannot be replaced"));
    rmSync(osFolder, { recursive: true, force: true });

    // --- Tape ---
    console.log("\n--- tape ---");
    const tapeSid = JSON.parse(textContent(await callTool(client, "create_machine", {}))).session_id;
    // 10 PRINT 6*7, tokenised
    const tape = basicTape("SIXBY7", [0x0d, 0x00, 0x0a, 0x09, 0xf1, 0x20, 0x36, 0x2a, 0x37, 0x0d, 0xff]);
    const chainFromTape = async (fileName, contents) => {
        const tapePath = resolve(tmpdir(), `jsbeeb-mcp-test-${process.pid}-${fileName}`);
        writeFileSync(tapePath, contents);
        try {
            const loaded = JSON.parse(
                textContent(await callTool(client, "load_tape", { session_id: tapeSid, image_path: tapePath })),
            );
            await callTool(client, "type_input", { session_id: tapeSid, text: "*TAPE" });
            await callTool(client, "type_input", { session_id: tapeSid, text: 'CHAIN""' });
            const run = JSON.parse(textContent(await callTool(client, "run_until_prompt", { session_id: tapeSid })));
            return { loaded, ran: /SIXBY7[\s\S]*\b42\b/.test(run.screenText) };
        } finally {
            unlinkSync(tapePath);
        }
    };
    const fromUef = await chainFromTape("sixby7.uef", tape);
    ok("load_tape names the tape", fromUef.loaded.tape.endsWith("sixby7.uef"));
    ok("a program CHAINed from tape runs", fromUef.ran);
    const fromZip = await chainFromTape("sixby7.zip", storedZip("SIXBY7.UEF", tape));
    ok("load_tape opens a zip for the tape inside", fromZip.loaded.tape === "SIXBY7.UEF" && fromZip.ran);

    await callTool(client, "type_input", { session_id: tapeSid, text: "PRINT 6*7\n" });
    const oneReturn = JSON.parse(
        textContent(await callTool(client, "run_until_prompt", { session_id: tapeSid })),
    ).screenText;
    ok("type_input presses no second RETURN after a newline", oneReturn.includes("42") && !/>\s*\n>/.test(oneReturn));

    // --- Keyboard buffer ---
    console.log("\n--- keyboard buffer ---");
    // Waits a second before reading, so a key pressed meanwhile sits in the buffer.
    const waitThenRead = '10 T%=TIME:REPEAT UNTIL TIME>T%+100\n20 PRINT "GOT[";INKEY$(0);"]"\n';
    const keyWhileWaiting = async (flush) => {
        await callTool(client, "load_basic", { session_id: tapeSid, source: waitThenRead });
        await callTool(client, "type_input", { session_id: tapeSid, text: "RUN" });
        await callTool(client, "key_down", { session_id: tapeSid, key: "X" });
        await callTool(client, "run_frames", { session_id: tapeSid, count: 5, clear: false });
        await callTool(client, "key_up", { session_id: tapeSid, key: "X" });
        if (flush) await callTool(client, "flush_keyboard_buffer", { session_id: tapeSid });
        return JSON.parse(textContent(await callTool(client, "run_until_prompt", { session_id: tapeSid }))).screenText;
    };
    ok("a key pressed early waits in the buffer", (await keyWhileWaiting(false)).includes("GOT[X]"));
    ok("flush_keyboard_buffer throws it away", (await keyWhileWaiting(true)).includes("GOT[]"));
    await callTool(client, "destroy_machine", { session_id: tapeSid });

    // --- Breakpoints in a sideways bank ---
    console.log("\n--- breakpoints in a bank ---");
    const bankSid = JSON.parse(textContent(await callTool(client, "create_machine", {}))).session_id;
    const serviceEntry = 0x8003;
    const dfsBank = 14;
    const emptyBank = 4;
    await callTool(client, "set_breakpoint", { session_id: bankSid, address: serviceEntry, bank: emptyBank });
    const unbroken = JSON.parse(
        textContent(await callTool(client, "type_input", { session_id: bankSid, text: "*HELP" })),
    );
    ok("a breakpoint in a bank nothing runs from stays quiet", unbroken.completed === true && !unbroken.breakpoint);
    await callTool(client, "clear_breakpoint", { session_id: bankSid, id: 0 });
    const setInDfs = JSON.parse(
        textContent(
            await callTool(client, "set_breakpoint", { session_id: bankSid, address: serviceEntry, bank: dfsBank }),
        ),
    );
    ok("set_breakpoint reports its bank", setInDfs.bank === dfsBank);
    const broken = JSON.parse(
        textContent(await callTool(client, "type_input", { session_id: bankSid, text: "*HELP" })),
    );
    ok(
        "one in DFS's bank stops at DFS's service entry",
        broken.breakpoint?.bank === dfsBank && broken.registers?.pc === serviceEntry,
    );
    await callTool(client, "destroy_machine", { session_id: bankSid });

    // --- run_until_address ---
    console.log("\n--- run_until_address ---");
    const loopSid = JSON.parse(textContent(await callTool(client, "create_machine", {}))).session_id;
    const loopStart = 0x2000;
    const afterInc = 0x2002;
    const loopJmp = 0x200b;
    // INC &70; OSBYTE 143 with an unclaimed service call, which every ROM's service entry sees; JMP back.
    const loopCode = [0xe6, 0x70, 0xa9, 0x8f, 0xa2, 0x60, 0xa0, 0x00, 0x20, 0xf4, 0xff, 0x4c, 0x00, 0x20];
    await callTool(client, "write_memory", { session_id: loopSid, address: loopStart, bytes: loopCode });
    await callTool(client, "type_input", { session_id: loopSid, text: "CALL &2000" });
    const runUntil = async (args) =>
        JSON.parse(textContent(await callTool(client, "run_until_address", { session_id: loopSid, ...args })));
    const loopPc = async () =>
        JSON.parse(textContent(await callTool(client, "read_registers", { session_id: loopSid }))).pc;

    const toInc = await runUntil({ address: afterInc });
    ok("run_until_address reaches the address", toInc.reached === true && toInc.stopped_reason === "address");
    ok("and stops with the PC there", toInc.registers.pc === afterInc && toInc.addressHex === "0x2002");
    const again = await runUntil({ address: afterInc });
    ok("running to the same address again goes round the loop", again.reached === true && again.cycles_run > 0);

    const timeoutSecs = 0.01;
    const nowhere = await runUntil({ address: 0x3000, timeout_secs: timeoutSecs });
    ok("an address never reached times out", nowhere.reached === false && nowhere.stopped_reason === "timeout");
    ok("after the time asked for", Math.abs(nowhere.cycles_run - timeoutSecs * 2_000_000) <= 16);

    const inDfs = await runUntil({ address: serviceEntry, bank: dfsBank });
    ok("run_until_address stops in a given bank", inDfs.reached === true && inDfs.registers.pc === serviceEntry);
    ok("and reports the bank", inDfs.bank === dfsBank);
    const inEmpty = await runUntil({ address: serviceEntry, bank: emptyBank, timeout_secs: timeoutSecs });
    ok("but not in a bank nothing runs from", inEmpty.reached === false && inEmpty.stopped_reason === "timeout");

    const loopBreakpoint = JSON.parse(
        textContent(await callTool(client, "set_breakpoint", { session_id: loopSid, address: loopStart })),
    );
    const beaten = await runUntil({ address: afterInc });
    ok(
        "a breakpoint on the way stops it first",
        beaten.reached === false &&
            beaten.stopped_reason === "breakpoint" &&
            beaten.breakpoint?.id === loopBreakpoint.breakpoint_id,
    );
    ok("with the PC at the breakpoint", beaten.registers.pc === loopStart);
    await client.callTool({ name: "run_until_prompt", arguments: { session_id: loopSid, timeout_secs: timeoutSecs } });
    const pending = await runUntil({ address: afterInc });
    ok(
        "a hit run_until_prompt left unreported comes first",
        pending.stopped_reason === "pending_breakpoint" && pending.breakpoint?.id === loopBreakpoint.breakpoint_id,
    );
    ok(
        "shaped like its other results",
        pending.reached === false &&
            pending.completed === undefined &&
            pending.address === afterInc &&
            pending.addressHex === "0x2002" &&
            pending.cycles_run === 0 &&
            pending.registers.pc === loopStart,
    );
    await callTool(client, "clear_breakpoint", { session_id: loopSid, id: 0 });

    const onTarget = JSON.parse(
        textContent(await callTool(client, "set_breakpoint", { session_id: loopSid, address: afterInc })),
    );
    const reachedThroughBreakpoint = await runUntil({ address: afterInc });
    ok(
        "a breakpoint on the address itself still reports it reached",
        reachedThroughBreakpoint.reached === true &&
            reachedThroughBreakpoint.stopped_reason === "address" &&
            reachedThroughBreakpoint.breakpoint?.id === onTarget.breakpoint_id,
    );
    await callTool(client, "clear_breakpoint", { session_id: loopSid, id: 0 });

    await runUntil({ address: afterInc });
    const atStop = JSON.parse(textContent(await callTool(client, "save_state", { session_id: loopSid }))).state_id;
    await runUntil({ address: loopJmp });
    await callTool(client, "restore_state", { session_id: loopSid, state_id: atStop });
    const fromStop = await runUntil({ address: afterInc });
    ok("a state saved at a run-until stop runs on past it", fromStop.reached === true && fromStop.cycles_run > 0);
    await callTool(client, "delete_state", { state_id: atStop });

    await callTool(client, "run_for_cycles", { session_id: loopSid, cycles: 1000 });
    const midPc = await loopPc();
    const notAtStop = JSON.parse(textContent(await callTool(client, "save_state", { session_id: loopSid }))).state_id;
    await callTool(client, "run_for_cycles", { session_id: loopSid, cycles: 1000 });
    await callTool(client, "set_breakpoint", { session_id: loopSid, address: midPc });
    await callTool(client, "restore_state", { session_id: loopSid, state_id: notAtStop });
    const atRestoredPc = JSON.parse(
        textContent(await callTool(client, "run_for_cycles", { session_id: loopSid, cycles: 1000 })),
    );
    ok(
        "a breakpoint at the PC of a state saved elsewhere fires at once",
        atRestoredPc.stopped_reason === "breakpoint" && atRestoredPc.cycles_run === 0,
    );
    await callTool(client, "clear_breakpoint", { session_id: loopSid, id: 0 });
    await callTool(client, "delete_state", { state_id: notAtStop });

    // --- coverage ---
    console.log("\n--- coverage ---");
    const noCoverage = await client.callTool({ name: "stop_coverage", arguments: { session_id: loopSid } });
    ok("stop_coverage with nothing recording is refused", noCoverage.isError === true);
    const started = JSON.parse(textContent(await callTool(client, "start_coverage", { session_id: loopSid })));
    ok("start_coverage starts recording", started.recording === true && started.restarted === false);
    await callTool(client, "run_for_cycles", { session_id: loopSid, cycles: 1000 });
    const restarted = JSON.parse(textContent(await callTool(client, "start_coverage", { session_id: loopSid })));
    ok("starting again says it restarted", restarted.restarted === true);
    await callTool(client, "run_for_cycles", { session_id: loopSid, cycles: 200000 });
    // Enough hot spots to list every address run, the loop's among the OS's.
    const everyAddress = 500;
    const coverage = JSON.parse(
        textContent(
            await callTool(client, "stop_coverage", {
                session_id: loopSid,
                max_ranges: 2000,
                max_hot_spots: everyAddress,
            }),
        ),
    );
    console.log(
        "coverage:",
        JSON.stringify({ ...coverage, ranges: coverage.ranges.slice(0, 5), hot_spots: coverage.hot_spots.slice(0, 5) }),
    );
    const loopRange = coverage.ranges.find((r) => r.startHex === "0x2000");
    ok(
        "the loop is one stretch of code",
        loopRange?.endHex === "0x200b" && loopRange.addresses === 6 && loopRange.bank === undefined,
    );
    ok(
        "ROM code in DFS's bank is told apart",
        coverage.ranges.some((r) => r.bank === dfsBank && r.startHex === "0x8003"),
    );
    ok(
        "and credited to no other bank",
        coverage.ranges.every((r) => r.bank === dfsBank || !rangeHolds(r, serviceEntry)),
    );
    ok("nothing is credited to a bank nothing runs from", !coverage.ranges.some((r) => r.bank === emptyBank));
    ok("totals add up", coverage.instructions_executed === coverage.ranges.reduce((n, r) => n + r.executions, 0));
    const hotLoop = coverage.hot_spots.filter((h) => h.addressHex === "0x2000" || h.addressHex === "0x200b");
    ok(
        "each of the loop's instructions is counted",
        hotLoop.length === 2 && Math.abs(hotLoop[0].count - hotLoop[1].count) <= 1,
    );
    ok(
        "hot spots are busiest first",
        coverage.hot_spots.every((h, i, all) => i === 0 || all[i - 1].count >= h.count),
    );
    const stoppedTwice = await client.callTool({ name: "stop_coverage", arguments: { session_id: loopSid } });
    ok("stop_coverage stops it", stoppedTwice.isError === true);

    await runUntil({ address: loopStart });
    await callTool(client, "start_coverage", { session_id: loopSid });
    await runUntil({ address: loopJmp });
    const oneLap = JSON.parse(
        textContent(await callTool(client, "stop_coverage", { session_id: loopSid, max_hot_spots: everyAddress })),
    );
    ok(
        "the instruction a stop resumes at is recorded",
        oneLap.hot_spots.some((h) => h.addressHex === "0x2000" && h.count === 1),
    );

    await callTool(client, "start_coverage", { session_id: loopSid });
    await runUntil({ address: afterInc });
    await runUntil({ address: afterInc });
    const twoStops = JSON.parse(
        textContent(await callTool(client, "stop_coverage", { session_id: loopSid, max_hot_spots: everyAddress })),
    );
    ok(
        "an address stopped at twice while recording counts twice",
        twoStops.hot_spots.some((h) => h.addressHex === "0x2002" && h.count === 2),
    );

    await callTool(client, "start_coverage", { session_id: loopSid });
    await callTool(client, "run_for_cycles", { session_id: loopSid, cycles: 200000 });
    const capped = JSON.parse(
        textContent(await callTool(client, "stop_coverage", { session_id: loopSid, max_ranges: 1, max_hot_spots: 3 })),
    );
    ok("max_ranges caps the stretches listed", capped.ranges.length === 1 && capped.ranges_total > 1);
    ok("max_hot_spots caps the hot spots", capped.hot_spots.length === 3);
    const resetVector = JSON.parse(
        textContent(await callTool(client, "read_memory", { session_id: loopSid, address: 0xfffc, length: 2 })),
    ).bytes;
    const resetEntry = resetVector[0] | (resetVector[1] << 8);
    await callTool(client, "start_coverage", { session_id: loopSid });
    await runUntil({ address: afterInc });
    await callTool(client, "reset", { session_id: loopSid });
    await callTool(client, "run_for_cycles", { session_id: loopSid, cycles: 1000 });
    const acrossReset = JSON.parse(
        textContent(await callTool(client, "stop_coverage", { session_id: loopSid, max_ranges: 2000 })),
    );
    ok(
        "coverage carries on across a reset",
        acrossReset.ranges.some((r) => rangeHolds(r, afterInc)) &&
            acrossReset.ranges.some((r) => parseInt(r.startHex, 16) === resetEntry),
    );

    await callTool(client, "start_coverage", { session_id: loopSid });
    await callTool(client, "destroy_machine", { session_id: loopSid });

    const andySid = JSON.parse(textContent(await callTool(client, "create_machine", { model: "Master" }))).session_id;
    const andyLoop = 0x8000;
    // SEI; ROMSEL |= &80 to page ANDY in; copy INC &70: JMP &8000 there; JMP &8000.
    const intoAndy = [
        0x78,
        0xa5,
        0xf4,
        0x09,
        0x80,
        0x8d,
        0x30,
        0xfe,
        ...[0xe6, 0x70, 0x4c, 0x00, 0x80].flatMap((byte, i) => [0xa9, byte, 0x8d, i, 0x80]),
        0x4c,
        0x00,
        0x80,
    ];
    await callTool(client, "write_memory", { session_id: andySid, address: loopStart, bytes: intoAndy });
    await callTool(client, "type_input", { session_id: andySid, text: "CALL &2000" });
    await callTool(client, "run_for_cycles", { session_id: andySid, cycles: 100000 });
    await callTool(client, "start_coverage", { session_id: andySid });
    await callTool(client, "run_for_cycles", { session_id: andySid, cycles: 100000 });
    const andyCoverage = JSON.parse(
        textContent(await callTool(client, "stop_coverage", { session_id: andySid, max_ranges: 2000 })),
    );
    ok(
        "code run from ANDY is credited to it",
        andyCoverage.ranges.some((r) => r.bank === "andy" && r.startHex === "0x8000" && r.endHex === "0x8002"),
    );
    ok(
        "and not to a sideways bank",
        andyCoverage.ranges.every((r) => r.bank === "andy" || !rangeHolds(r, andyLoop)),
    );
    await callTool(client, "destroy_machine", { session_id: andySid });

    // MOS 0.10 pages BASIC, in socket bank 12, by writing 0 to ROMSEL.
    const aliasedSid = JSON.parse(
        textContent(await callTool(client, "create_machine", { model: "B-MOS0.10" })),
    ).session_id;
    await callTool(client, "start_coverage", { session_id: aliasedSid });
    await callTool(client, "type_input", { session_id: aliasedSid, text: "PRINT 6*7" });
    await callTool(client, "run_until_prompt", { session_id: aliasedSid });
    const aliasedCoverage = JSON.parse(
        textContent(await callTool(client, "stop_coverage", { session_id: aliasedSid, max_ranges: 2000 })),
    );
    ok(
        "code run through an aliased ROMSEL is credited to the socket's bank",
        aliasedCoverage.ranges.some((r) => r.bank === 12),
    );
    ok(
        "and not to the ROMSEL value",
        aliasedCoverage.ranges.every((r) => typeof r.bank !== "number" || r.bank >= 12),
    );
    await callTool(client, "destroy_machine", { session_id: aliasedSid });

    // --- VDFS, teletext and CPU multiplier ---
    console.log("\n--- vdfs ---");
    const vdfsFolder = mkdtempSync(join(tmpdir(), "jsbeeb-mcp-vdfs-"));
    const vdfsSid = JSON.parse(
        textContent(await callTool(client, "create_machine", { vdfs_folder: vdfsFolder })),
    ).session_id;
    await callTool(client, "type_input", { session_id: vdfsSid, text: "*VDFS" });
    await callTool(client, "type_input", { session_id: vdfsSid, text: 'F%=OPENOUT "OPEN":BPUT#F%,65' });
    await callTool(client, "run_until_prompt", { session_id: vdfsSid });
    ok(
        "a file the BBC still has open is in the VDFS folder when the call returns",
        readFileSync(join(vdfsFolder, "OPEN"), "latin1") === "A",
    );
    const vdfsKeep = await client.callTool({ name: "history", arguments: { session_id: vdfsSid, recent: 3 } });
    ok("a VDFS machine refuses to keep history", vdfsKeep.isError === true);
    const vdfsState = JSON.parse(textContent(await callTool(client, "save_state", { session_id: vdfsSid }))).state_id;
    await callTool(client, "destroy_machine", { session_id: vdfsSid });
    rmSync(vdfsFolder, { recursive: true });
    const relativeVdfs = await client.callTool({ name: "create_machine", arguments: { vdfs_folder: "games" } });
    ok("a relative VDFS folder is refused", relativeVdfs.isError === true);

    const fittedSid = JSON.parse(
        textContent(await callTool(client, "create_machine", { teletext_adaptor: true, cpu_multiplier: 2 })),
    ).session_id;
    const intoFitted = await client.callTool({
        name: "restore_state",
        arguments: { session_id: fittedSid, state_id: vdfsState },
    });
    ok(
        "a state restores only into a machine fitted the same, teletext, multiplier and VDFS included",
        intoFitted.isError === true &&
            ["teletext_adaptor", "cpu_multiplier", "vdfs"].every((f) => textContent(intoFitted).includes(f)),
    );
    await callTool(client, "delete_state", { state_id: vdfsState });
    await callTool(client, "destroy_machine", { session_id: fittedSid });

    // --- Econet ---
    console.log("\n--- econet ---");
    const econetSid = JSON.parse(
        textContent(await callTool(client, "create_machine", { econet: true, station_id: 42 })),
    ).session_id;
    await callTool(client, "type_input", { session_id: econetSid, text: "PRINT ?&FE18" });
    const station = JSON.parse(textContent(await callTool(client, "run_until_prompt", { session_id: econetSid })));
    ok("the station number reads back from the Econet links", /^\s+42$/m.test(station.screenText));
    const econetHistory = JSON.parse(textContent(await callTool(client, "history", { session_id: econetSid })));
    const econetKeep = await client.callTool({ name: "history", arguments: { session_id: econetSid, recent: 3 } });
    const econetOff = await client.callTool({
        name: "history",
        arguments: { session_id: econetSid, recent: 0, seconds: 0 },
    });
    ok(
        "an Econet machine keeps no history, refuses to start one, and takes none",
        econetHistory.snapshots === 0 && econetKeep.isError === true && !econetOff.isError,
    );
    await callTool(client, "destroy_machine", { session_id: econetSid });
    const stationAlone = await client.callTool({ name: "create_machine", arguments: { station_id: 42 } });
    ok("a station number without Econet is refused", stationAlone.isError === true);

    const masterNetSid = JSON.parse(
        textContent(await callTool(client, "create_machine", { model: "Master", econet: true })),
    ).session_id;
    for (const line of ["*NET", "*I AM SYST", "*CAT"])
        await callTool(client, "type_input", { session_id: masterNetSid, text: line });
    const catalogue = JSON.parse(textContent(await callTool(client, "run_until_prompt", { session_id: masterNetSid })));
    ok("a Master logs on to the file server and catalogues it", /Dir\. \$ .*Lib\. LIBRARY/.test(catalogue.screenText));
    const { state_id: netState } = JSON.parse(
        textContent(await callTool(client, "save_state", { session_id: masterNetSid })),
    );
    const listedNet = JSON.parse(textContent(await callTool(client, "list_states", {}))).states.find(
        (s) => s.state_id === netState,
    );
    ok(
        "list_states says how the machine was fitted",
        listedNet?.fitted?.econet === true && listedNet.fitted.station_id === 101,
    );
    const plainMasterSid = JSON.parse(
        textContent(await callTool(client, "create_machine", { model: "Master" })),
    ).session_id;
    const intoPlain = await client.callTool({
        name: "restore_state",
        arguments: { session_id: plainMasterSid, state_id: netState },
    });
    ok(
        "an Econet state will not restore into a machine without Econet",
        intoPlain.isError === true && textContent(intoPlain).includes("econet true there, false here"),
    );
    const otherNetSid = JSON.parse(
        textContent(await callTool(client, "create_machine", { model: "Master", econet: true })),
    ).session_id;
    await callTool(client, "restore_state", { session_id: otherNetSid, state_id: netState });
    for (const line of ["*I AM SYST", "*CAT"])
        await callTool(client, "type_input", { session_id: otherNetSid, text: line });
    const relogged = JSON.parse(textContent(await callTool(client, "run_until_prompt", { session_id: otherNetSid })));
    ok(
        "and another Master with Econet logs on again after restoring it",
        /Dir\. \$ .*Lib\. LIBRARY/.test(relogged.screenText),
    );
    const tubeSid = JSON.parse(
        textContent(await callTool(client, "create_machine", { model: "Master", tube: true })),
    ).session_id;
    const { state_id: tubeState } = JSON.parse(
        textContent(await callTool(client, "save_state", { session_id: tubeSid })),
    );
    const intoNoTube = await client.callTool({
        name: "restore_state",
        arguments: { session_id: plainMasterSid, state_id: tubeState },
    });
    ok(
        "a tube state will not restore into a machine without one",
        intoNoTube.isError === true && textContent(intoNoTube).includes("tube Tube65C102 there, false here"),
    );
    const otherTubeSid = JSON.parse(
        textContent(await callTool(client, "create_machine", { model: "Master", tube: "Tube65C02" })),
    ).session_id;
    const intoOtherTube = await client.callTool({
        name: "restore_state",
        arguments: { session_id: otherTubeSid, state_id: tubeState },
    });
    ok(
        "a Master can be fitted with the B's 65C02, and a Turbo state will not restore into it",
        intoOtherTube.isError === true && textContent(intoOtherTube).includes("tube Tube65C102 there, Tube65C02 here"),
    );
    await callTool(client, "destroy_machine", { session_id: otherTubeSid });
    await callTool(client, "delete_state", { state_id: tubeState });
    await callTool(client, "destroy_machine", { session_id: tubeSid });
    await callTool(client, "delete_state", { state_id: netState });
    for (const id of [masterNetSid, plainMasterSid, otherNetSid])
        await callTool(client, "destroy_machine", { session_id: id });
    const atomNet = await client.callTool({ name: "create_machine", arguments: { model: "Atom", econet: true } });
    ok("the Atom refuses Econet", atomNet.isError === true);

    // --- VideoNuLA ---
    console.log("\n--- VideoNuLA ---");
    // Colour 0 to full red through the NuLA palette at &FE23; a plain ULA takes the writes as &FE21's.
    async function backgroundAfterNulaRed(sid) {
        await callTool(client, "type_input", { session_id: sid, text: "MODE 1:?&FE23=&0F:?&FE23=0" });
        await callTool(client, "run_until_prompt", { session_id: sid });
        await callTool(client, "run_frames", { session_id: sid, count: 2 });
        const shot = await callTool(client, "screenshot", { session_id: sid, active_only: true });
        const png = Buffer.from(shot.content.find((c) => c.type === "image").data, "base64");
        const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
        const centre = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels;
        return [...data.subarray(centre, centre + 3)];
    }
    const nulaSid = JSON.parse(textContent(await callTool(client, "create_machine", { video_nula: true }))).session_id;
    const nulaBackground = await backgroundAfterNulaRed(nulaSid);
    ok(
        "a VideoNuLA takes a palette written at &FE23",
        nulaBackground[0] > 200 && nulaBackground[1] < 50 && nulaBackground[2] < 50,
    );
    const ulaSid = JSON.parse(textContent(await callTool(client, "create_machine", {}))).session_id;
    const ulaBackground = await backgroundAfterNulaRed(ulaSid);
    ok("a machine without one does not", !(ulaBackground[0] > 200 && ulaBackground[1] < 50 && ulaBackground[2] < 50));
    const { state_id: nulaState } = JSON.parse(
        textContent(await callTool(client, "save_state", { session_id: nulaSid })),
    );
    const intoUla = await client.callTool({
        name: "restore_state",
        arguments: { session_id: ulaSid, state_id: nulaState },
    });
    ok(
        "a VideoNuLA state will not restore into a machine without one",
        intoUla.isError === true && textContent(intoUla).includes("video_nula true there, false here"),
    );
    await callTool(client, "delete_state", { state_id: nulaState });
    for (const id of [nulaSid, ulaSid]) await callTool(client, "destroy_machine", { session_id: id });
    const atomNula = await client.callTool({ name: "create_machine", arguments: { model: "Atom", video_nula: true } });
    ok("the Atom refuses a VideoNuLA", atomNula.isError === true);

    // --- Sideways ROMs ---
    console.log("\n--- sideways ROMs ---");
    async function romTitle(sid, bank, length) {
        const { bytes } = JSON.parse(
            textContent(await callTool(client, "read_memory", { session_id: sid, address: 0x8009, length, bank })),
        );
        return String.fromCharCode(...bytes);
    }
    const romsSid = JSON.parse(
        textContent(
            await callTool(client, "create_machine", {
                model: "B-stock",
                bank_roms: [{ bank: 15, rom: "ats-3.0.rom" }],
                extra_roms: ["ample.rom"],
            }),
        ),
    ).session_id;
    ok("bank_roms fits a ROM in the bank it names", (await romTitle(romsSid, 15, 3)) === "ATS");
    ok("extra_roms fills the highest bank left free", (await romTitle(romsSid, 14, 5)) === "AMPLE");
    await callTool(client, "type_input", { session_id: romsSid, text: "*HELP" });
    const help = JSON.parse(textContent(await callTool(client, "run_until_prompt", { session_id: romsSid })));
    ok("and the MOS finds both", help.screenText.includes("ATS") && help.screenText.includes("AMPLE"));
    await callTool(client, "destroy_machine", { session_id: romsSid });
    const bank16 = await client.callTool({
        name: "create_machine",
        arguments: { bank_roms: [{ bank: 16, rom: "ats-3.0.rom" }] },
    });
    ok("a bank past 15 is refused", bank16.isError === true);
    const unnamed = await client.callTool({ name: "create_machine", arguments: { extra_roms: [""] } });
    ok("an empty ROM name is refused", unnamed.isError === true);
    const taken = await client.callTool({
        name: "create_machine",
        arguments: { model: "B-stock", bank_roms: [{ bank: 13, rom: "ats-3.0.rom" }] },
    });
    ok(
        "a bank the model's own ROMs fill is refused",
        taken.isError === true && textContent(taken).includes("already holds"),
    );
    const noSocket = await client.callTool({
        name: "create_machine",
        arguments: { model: "B-stock", bank_roms: [{ bank: 3, rom: "ats-3.0.rom" }] },
    });
    ok("as is a bank with no socket", noSocket.isError === true && textContent(noSocket).includes("4 ROM sockets"));
    for (const romArgs of [{ extra_roms: ["ats-3.0.rom"] }, { bank_roms: [{ bank: 15, rom: "ats-3.0.rom" }] }]) {
        const atomRoms = await client.callTool({ name: "create_machine", arguments: { model: "Atom", ...romArgs } });
        ok(
            `the Atom refuses ${Object.keys(romArgs)[0]}`,
            atomRoms.isError === true && textContent(atomRoms).includes("no sideways ROM banks"),
        );
    }

    // --- Atom ---
    console.log("\n--- Atom ---");
    const atomResult = await callTool(client, "create_machine", { model: "Atom" });
    const { session_id: atomSid, boot_output: atomBoot } = JSON.parse(textContent(atomResult));
    ok("Atom boots to its prompt", atomBoot.screenText.includes("ACORN ATOM"));
    const atomInternal = await client.callTool({ name: "key_down", arguments: { session_id: atomSid, internal: 66 } });
    ok("the Atom has no internal key numbers", atomInternal.isError === true);
    const atomRept = JSON.parse(textContent(await callTool(client, "key_down", { session_id: atomSid, key: "REPT" })));
    ok("the Atom presses its own keys by name", atomRept.pressed[0]?.name === "REPT");
    await callTool(client, "key_up", { session_id: atomSid, key: "REPT" });
    const atomHeld = JSON.parse(textContent(await callTool(client, "keyboard_state", { session_id: atomSid })));
    ok("and releases them", atomHeld.held_keys.length === 0);
    const atomCaps = await client.callTool({ name: "key_down", arguments: { session_id: atomSid, key: "CAPSLOCK" } });
    ok("a BBC-only name is refused on the Atom", atomCaps.isError === true);
    ok(
        "with the Atom's own list",
        textContent(atomCaps).includes("LOCK") && !textContent(atomCaps).includes("CAPSLOCK,"),
    );
    await callTool(client, "type_input", { session_id: atomSid, text: "PRINT 6*7" });
    const atomRun = JSON.parse(textContent(await callTool(client, "run_until_prompt", { session_id: atomSid })));
    console.log("Atom output:", JSON.stringify(atomRun.screenText));
    ok("Atom types and runs to its prompt", atomRun.screenText.includes("42"));
    const atomFlush = await client.callTool({ name: "flush_keyboard_buffer", arguments: { session_id: atomSid } });
    ok("the Atom has no keyboard buffer to flush", atomFlush.isError === true);
    const atomSound = [];
    for (const name of ["read_sound_state", "start_sound_capture", "stop_sound_capture"])
        atomSound.push(textContent(await callTool(client, name, { session_id: atomSid })));
    ok(
        "the Atom's sound tools say it has no sound chip",
        atomSound.every((text) => text === "This machine has no sound chip"),
    );
    const atomDir = mkdtempSync(join(tmpdir(), "jsbeeb-mcp-atom-"));
    const atomPath = join(atomDir, "atom.json.gz");
    const atomText = { session_id: atomSid, address: 0x2900, length: 1 };
    await callTool(client, "write_memory", { session_id: atomSid, address: atomText.address, bytes: [0x42] });
    await callTool(client, "save_snapshot_file", { session_id: atomSid, path: atomPath });
    await callTool(client, "write_memory", { session_id: atomSid, address: atomText.address, bytes: [0x99] });
    await callTool(client, "load_snapshot_file", { session_id: atomSid, path: atomPath });
    ok(
        "an Atom's snapshot file puts it back",
        JSON.parse(textContent(await callTool(client, "read_memory", atomText))).bytes[0] === 0x42,
    );
    rmSync(atomDir, { recursive: true });
    await callTool(client, "destroy_machine", { session_id: atomSid });

    // --- run_disc (one-shot) ---
    console.log("\n--- run_disc (one-shot) ---");
    const runDiscResult = await callTool(client, "run_disc", {
        image_path: resolve(__dirname, "examples/hello.ssd"),
        screenshot: true,
    });
    const rdText = textContent(runDiscResult);
    const rdParsed = JSON.parse(rdText);
    console.log("run_disc output:", JSON.stringify(rdParsed.output.screenText));
    ok("run_disc returns output", !!rdParsed.output);
    const rdImg = imageContent(runDiscResult);
    ok("run_disc returns screenshot", !!rdImg);

    // --- Replay debugging ---
    console.log("\n--- replay debugging ---");
    const replaySid = JSON.parse(textContent(await callTool(client, "create_machine", {}))).session_id;
    const call = (name, args) => callTool(client, name, { session_id: replaySid, ...args });
    const tool = async (name, args) => JSON.parse(textContent(await call(name, args)));
    const keptAtStart = await tool("history", {});
    console.log("history:", JSON.stringify(keptAtStart));
    ok(
        "history is kept from the start, as the page keeps it, and says how far back it reaches",
        keptAtStart.recent === 3 &&
            keptAtStart.seconds === 30 &&
            keptAtStart.snapshots > 0 &&
            keptAtStart.reaches_back_cycles > 0,
    );

    // SEI and LDX #0, then for ever JSR to STX &1900 and RTS, and INX.
    const loopAt = 0x2000,
        callAt = 0x2003,
        afterCall = 0x2006,
        jmpAt = 0x2007,
        subAt = 0x2010,
        rtsAt = 0x2013;
    const counter = 0x1900;
    await call("write_memory", {
        address: loopAt,
        bytes: [0x78, 0xa2, 0x00, 0x20, 0x10, 0x20, 0xe8, 0x4c, 0x03, 0x20],
    });
    await call("write_memory", { address: subAt, bytes: [0x8e, counter & 0xff, counter >> 8, 0x60] });
    const startLoop = async () => {
        await call("type_input", { text: `CALL &${loopAt.toString(16)}` });
        while ((await tool("keyboard_state", {})).typing_pending) await tool("run_for_cycles", { cycles: 40000 });
        await tool("run_frames", { count: 5 });
    };
    const beforeTyping = (await tool("read_registers", {})).elapsed_cycles;
    await startLoop();
    const acrossTyping = await tool("step_back", { to_cycle: beforeTyping });
    ok(
        "step_back replays across the text type_input typed",
        acrossTyping.moved && acrossTyping.registers.elapsed_cycles === beforeTyping,
    );
    await startLoop();

    await tool("run_until_address", { address: afterCall, timeout_secs: 1 });
    const over = await tool("step_back", { over: true });
    ok("step_back over lands on the call it returned from", over.moved && over.registers.pc === callAt);
    const one = await tool("step_back", {});
    ok("step_back goes back one instruction", one.moved && one.registers.pc === jmpAt);
    await tool("run_until_address", { address: rtsAt, timeout_secs: 1 });
    const out = await tool("step_back_out", {});
    ok("step_back_out lands on the JSR that entered the routine", out.moved && out.registers.pc === callAt);
    const traced = await tool("trace", { count: 3 });
    const newest = traced.entries.at(-1);
    ok(
        "trace ends with the instruction that ran last",
        traced.entries.length === 3 && newest.addressHex === "0x2007" && newest.instruction === "JMP $2003",
    );

    await tool("set_breakpoint", { address: afterCall });
    const stop = await tool("run_for_cycles", { cycles: 40000 });
    const reversed = await tool("reverse_continue", {});
    ok(
        "reverse_continue lands on the breakpoint's previous hit",
        reversed.moved &&
            reversed.registers.pc === afterCall &&
            reversed.registers.x === ((stop.registers.x + 0xff) & 0xff),
    );
    const onwards = await tool("run_for_cycles", { cycles: 40000 });
    ok(
        "and runs on from there to the next hit",
        onwards.registers.pc === afterCall && onwards.registers.x === stop.registers.x,
    );
    await tool("step_back", { to_cycle: reversed.registers.elapsed_cycles });
    await call("clear_breakpoint", { id: 0 });

    const searchedAt = (await tool("read_registers", {})).elapsed_cycles;
    const wrote = await tool("who_wrote", { address: counter });
    console.log("who_wrote:", JSON.stringify(wrote));
    ok(
        "who_wrote names the instruction and the value, and how long ago",
        wrote.found &&
            wrote.pc === subAt &&
            wrote.value === reversed.registers.x &&
            wrote.cycles_ago === searchedAt - wrote.cycle,
    );
    const toWrite = await tool("step_back", { to_cycle: wrote.cycle });
    ok(
        "step_back to_cycle goes to the write",
        toWrite.moved && toWrite.registers.pc === subAt && toWrite.registers.elapsed_cycles === wrote.cycle,
    );
    const untouched = await tool("who_wrote", { address: 0x1b00 });
    ok(
        "who_wrote says how far back it looked when nothing wrote the byte",
        !untouched.found && untouched.searched_cycles > 0 && /as far back as the history goes/.test(untouched.why),
    );
    const rom = await tool("who_wrote", { address: 0xc000 });
    ok("who_wrote refuses ROM, which no write changes", !rom.found && /ROM/.test(rom.refusal));
    await call("write_memory", { address: 0x1a00, bytes: [0x55] });
    await tool("run_frames", { count: 2 });
    const poked = await tool("who_wrote", { address: 0x1a00 });
    ok("who_wrote finds a write_memory, with no pc", poked.found && poked.pc === null && poked.value === 0x55);

    await call("write_memory", { address: 0x1a00, bytes: [0x66], bank: 0 });
    const beforeRefusal = await tool("read_registers", {});
    const pastBank = await tool("step_back", {});
    const afterRefusal = await tool("read_registers", {});
    ok(
        "step_back refuses to go back past a write to a chosen bank, and stays put",
        !pastBank.moved &&
            /paged in/.test(pastBank.refusal) &&
            afterRefusal.elapsed_cycles === beforeRefusal.elapsed_cycles,
    );
    // Enough frames for a snapshot after the write, so the search stops there rather than refusing outright.
    await tool("run_frames", { count: 5 });
    const stoppedAtBank = await tool("who_wrote", { address: 0x1b00 });
    ok(
        "who_wrote says what it could not search back past",
        !stoppedAtBank.found && /cannot go back past a write to memory paged in/.test(stoppedAtBank.why),
    );
    const both = await client.callTool({
        name: "step_back",
        arguments: { session_id: replaySid, over: true, to_cycle: 0 },
    });
    ok("step_back refuses over and to_cycle together", both.isError === true);

    // Reading the System VIA's timer 1 low byte clears the timer's interrupt flag; peeking at it does not.
    const sysViaT1Low = 0xfe44,
        sysViaIfr = 0xfe4d,
        timer1Flag = 0x40;
    const ifr = async () => (await tool("read_memory", { address: sysViaIfr, length: 1 })).bytes[0];
    await tool("run_frames", { count: 2 });
    const flagged = (await ifr()) & timer1Flag;
    await callTool(client, "disassemble", { session_id: replaySid, address: sysViaT1Low, count: 1 });
    ok(
        "disassemble at a device register leaves the device as it was",
        flagged !== 0 && ((await ifr()) & timer1Flag) === flagged,
    );

    const longRunCycles = 2000000;
    const startedAt = (await tool("read_registers", {})).elapsed_cycles;
    const longRun = call("run_for_cycles", { cycles: longRunCycles });
    const meanwhile = await tool("read_registers", {});
    await longRun;
    ok("a session's calls wait for the one before to finish", meanwhile.elapsed_cycles >= startedAt + longRunCycles);

    const off = await tool("history", { recent: 0, seconds: 0 });
    ok("history turns off", off.snapshots === 0 && off.reaches_back_cycles === undefined);
    const noHistory = await tool("step_back_out", {});
    ok("with no history, a step back says so", !noHistory.moved && /no history/.test(noHistory.refusal));
    const backOn = await tool("history", { seconds: 5 });
    ok("history keeps the sizes it is not given", backOn.recent === 0 && backOn.seconds === 5);
    await callTool(client, "destroy_machine", { session_id: replaySid });

    const stdoutLabel = transportErrors.length ? `first: ${transportErrors[0]}` : "none";
    ok(`stdout carries only JSON-RPC (${stdoutLabel})`, transportErrors.length === 0);

    // --- Results ---
    console.log(`\n${"─".repeat(40)}`);
    console.log(`Results: ${passed} passed, ${failed} failed`);

    await client.close();
    process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
    console.error("Test error:", err);
    process.exit(1);
});
