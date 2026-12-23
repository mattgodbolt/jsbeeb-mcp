# jsbeeb-mcp

An [MCP (Model Context Protocol)](https://modelcontextprotocol.io) server that
exposes [jsbeeb](https://github.com/mattgodbolt/jsbeeb), a headless emulator of
the BBC Micro and the Acorn Atom, to AI assistants (Claude, Cursor, etc.).

Write a BASIC program, run it, get the text output and a screenshot — all
without opening a browser.

## Quick start — no install needed

```bash
npx jsbeeb-mcp
```

That's it. `npx` downloads and runs the server on demand.

## Connecting to your LLM

### Claude Desktop

Add to your config file and restart Claude:

- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "jsbeeb": {
      "command": "npx",
      "args": ["jsbeeb-mcp"]
    }
  }
}
```

### Claude Code (CLI)

```bash
claude mcp add jsbeeb -- npx jsbeeb-mcp
```

Or add directly in `.claude/settings.json` (project-level) or
`~/.claude/settings.json` (global):

```json
{
  "mcpServers": {
    "jsbeeb": {
      "command": "npx",
      "args": ["jsbeeb-mcp"]
    }
  }
}
```

### Cursor

Add to `.cursor/mcp.json` in your project root or `~/.cursor/mcp.json` globally:

```json
{
  "mcpServers": {
    "jsbeeb": {
      "command": "npx",
      "args": ["jsbeeb-mcp"]
    }
  }
}
```

### VS Code (GitHub Copilot)

Add to `.vscode/mcp.json` in your project:

```json
{
  "servers": {
    "jsbeeb": {
      "type": "stdio",
      "command": "npx",
      "args": ["jsbeeb-mcp"]
    }
  }
}
```

### Anything else that speaks MCP

Run the server and point your client at it:

```bash
npx jsbeeb-mcp
# server speaks JSON-RPC over stdio
```

## Tools

### One-shot convenience tools _(no session management needed)_

#### `run_basic`

Boot a BBC Micro, load a BASIC program, run it, return text output and an
optional screenshot, then clean up.

```json
{
  "source": "10 PRINT \"HELLO WORLD\"\n20 GOTO 10",
  "model": "B-DFS1.2",
  "timeout_secs": 10,
  "screenshot": true
}
```

It also takes `create_machine`'s machine options (`os`, `idle_address`,
`bank_roms`, `extra_roms`, `cmos`, `tube` and the rest, described under
[session-based tools](#session-based-tools)), as `run_disc` does, so a one-shot can run
on a fitted machine or an OS under test. The exception is `tube` on
`run_basic`, which is refused: a program cannot be loaded into a second
processor's memory.

```json
{
  "source": "*FX200,3\nPRINT ?&258",
  "model": "Master",
  "os": "file:///path/to/mos320.rom",
  "bank_roms": [{ "bank": 12, "rom": "master/anfs-4.25.rom" }]
}
```

#### `run_disc`

Boot a BBC Micro, load a disc image, autoboot it (SHIFT+BREAK), return text
output and an optional screenshot, then clean up. The disc is a file on the
machine running the server (`image_path`), or a reference the way jsbeeb's own
URLs name one (`image_ref`): `sth:Acornsoft/Elite.zip` for a Stairway to Hell disc,
`hfe:<path>` for one from the BBC disc archive, `bitshifters:<path>` for one
of the Bitshifters' demos, `github:owner/repo[@ref]/path` for a file in a GitHub
repo (`@~latest` takes the tag of its latest release), or an `http(s):` or
`file:` URL. Zips are opened and the disc inside used.

```json
{
  "image_path": "/path/to/game.ssd",
  "model": "B-DFS1.2",
  "timeout_secs": 30,
  "screenshot": true
}
```

```json
{
  "image_ref": "sth:Acornsoft/Elite.zip",
  "model": "B-DFS1.2",
  "timeout_secs": 30
}
```

### Session-based tools

For multi-step interaction (debugging, iterative development), these tools
work on a session `create_machine` returns. Calls that name the same
`session_id` run one at a time, in the order they arrive.

| Tool                    | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `create_machine`        | Boot any machine jsbeeb has (BBC B, Master 128, Master Compact, Acorn Atom), returns a `session_id`; options fit a Tube second processor (`tube`: `true` for the model's own, or `"Tube65C02"` or `"Tube65C102"`), set [CMOS bytes](#cmos-settings) (`cmos`, for a Master or Compact), `econet` (with `station_id`), `video_nula`, `teletext_adaptor`, a quicker CPU (`cpu_multiplier`), a host [VDFS](#vdfs) folder (`vdfs_folder`) and sideways ROMs (`extra_roms`, `bank_roms`; see [Sideways ROMs](#sideways-roms)) |
| `destroy_machine`       | Free a session                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `load_basic`            | Tokenise + load BBC BASIC source into PAGE                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `type_input`            | Type text at the current keyboard prompt, then one RETURN unless the text ends in a newline                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `run_until_prompt`      | Run until BASIC/OS prompt, return captured screen text                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `screenshot`            | Capture the last fully-painted frame as a PNG image, plus the frame counter                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `read_memory`           | Read bytes from the memory map (with hex dump), reporting which bank was paged; `bank` / `shadow` pick another                                                                                                                                                                                                                                                                                                                                                                                                          |
| `write_memory`          | Poke bytes into memory, into a chosen `bank` or `shadow` RAM if asked                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `read_registers`        | Get 6502 CPU registers (PC, A, X, Y, S, P), the frame counter and elapsed cycles                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `inspect_hardware`      | Read the VIAs, CRTC, video ULA, sound chip, FDC and the rest by their datasheet names, with no side effects (unlike `read_memory` of a device register); name a `device` for one                                                                                                                                                                                                                                                                                                                                        |
| `set_breakpoint`        | Stop (or, with `action: log`, record) on an execute, read, write or access of an address or `end` range, optionally only `bank`, when a `condition` holds, or from the Nth `hit_count`; or on `brk`, `undocumented`, `irq`, `nmi`, `vsync` or a TV `line`                                                                                                                                                                                                                                                               |
| `list_breakpoints`      | The machine's breakpoints, with how often each has been hit                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `update_breakpoint`     | Change a breakpoint's range, condition, hit count, action or `enabled` without setting it again                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `drain_breakpoint_log`  | The hits that `log` breakpoints recorded since the last call (address, pc, value and old value), up to `limit`, with the count `dropped` and `omitted`                                                                                                                                                                                                                                                                                                                                                                  |
| `clear_breakpoint`      | Remove a breakpoint by id, or all of them with id 0                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `run_for_cycles`        | Run N CPU cycles, or up to a breakpoint; reports `cycles_run`, the count actually run (drains output by default — use `clear: false` to peek without consuming)                                                                                                                                                                                                                                                                                                                                                         |
| `run_frames`            | Advance N painted frames — use this, not `run_for_cycles`, to step the display                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `run_until_address`     | Run until the PC reaches an address (in one sideways `bank` if given), or `timeout_secs` pass; reports `reached`, `stopped_reason` and the registers                                                                                                                                                                                                                                                                                                                                                                    |
| `step_back`             | Step back one instruction, back `over` the call just returned from, or back `to_cycle` (see [Stepping back](#stepping-back))                                                                                                                                                                                                                                                                                                                                                                                            |
| `step_back_out`         | Step back to the JSR, BRK or interrupt that entered the current routine                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `reverse_continue`      | Run backwards to the newest hit of a breakpoint set with `set_breakpoint`                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `who_wrote`             | Find the last write to a byte: the instruction, the value, the cycle and how long ago                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `trace`                 | The last instructions run before now, and the interrupts taken between them, with the registers as each began                                                                                                                                                                                                                                                                                                                                                                                                           |
| `history`               | See or set how much history the machine keeps for stepping back                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `start_coverage`        | Start counting every instruction address the host CPU executes                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `stop_coverage`         | Stop counting and summarise: stretches of code run, by bank, and the hottest addresses                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `load_disc`             | Put a disc in drive 0 or 1, from a file, an archive or a URL                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `load_tape`             | Put a `.uef` tape (or a zip holding one) in the cassette recorder and press PLAY, from a file or a URL                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `key_down`              | Press and hold a key, by the machine's name for it (`SHIFT`, `A`, `RETURN`, `F0`, `COLON_STAR`) or by BBC internal key number, INKEY number, or matrix col/row                                                                                                                                                                                                                                                                                                                                                          |
| `key_up`                | Release a held key, named the same ways                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `keyboard_state`        | What is held (name, matrix position, internal key number) and whether typing is pending                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `release_all_keys`      | Release everything and drop typing an interrupted `type_input` left pending                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `flush_keyboard_buffer` | Throw away keys the OS has buffered but not yet read                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `reset`                 | Reset the machine; with `autoboot: true`, holds SHIFT during reset (SHIFT+BREAK)                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `boot_disc`             | Load a disc image (file, archive or URL) and autoboot it (SHIFT+BREAK)                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `save_state`            | Snapshot the whole machine server-side, returns a `state_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `restore_state`         | Put a session back to a saved state (same model and fittings only)                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `save_snapshot_file`    | Save the machine to a file in the format jsbeeb's web page saves and loads                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `load_snapshot_file`    | Load a file from `save_snapshot_file` or the web page into a session (same model and co-processor, and the same fittings where the file names them)                                                                                                                                                                                                                                                                                                                                                                     |
| `list_states`           | List saved states, newest first                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `delete_state`          | Discard a saved state and free its memory                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

`create_machine` runs the machine to its prompt before it returns, and fails if
it gets none within `boot_timeout_secs`. For a machine that may never reach one,
such as one with a ROM or CMOS settings under test, `wait_for_prompt: false`
returns it at power-on instead, with nothing run and no `boot_output`, for
`run_for_cycles`, `run_until_prompt`, `screenshot` and `reset` to take from
there.

### Sideways ROMs

`create_machine` fits extra sideways ROMs on any BBC model. `extra_roms` is a
list of ROMs for the banks the model leaves free, highest first, passing over
its sideways RAM; `bank_roms` puts each ROM in the bank it names, as
`[{ "bank": 15, "rom": "ats-3.0.rom" }]`, before the fittings' ROMs and
`extra_roms` fill the rest.
A ROM is named as jsbeeb names one: a file under jsbeeb's own `roms` folder
by its name there (`ats-3.0.rom`, `b1770/zADFS.ROM`), a `file:` URL for any
other file on this machine (a bare path is looked for under that folder), an
`http(s):` URL, or `github:owner/repo[@ref]/path`; a zip holding a `.rom` is
opened. The machine is not created if a ROM does not fit: more `extra_roms` or
fittings' ROMs than free banks, or a `bank_roms` bank the model has no socket
for (B-stock and B-MOS0.10 have four, banks 12 to 15), one its OS or other ROMs
fill, or one named twice. A sideways RAM bank takes the image as its contents.
The Atom takes neither.

### CMOS settings

`create_machine`'s `cmos` sets bytes of a Master's CMOS RAM, or a Compact's
EEPROM, before the machine first starts, over the model's defaults, as a list of
`{ "byte": 5, "value": 233 }`; with `econet`, the station number goes over them.
A byte named twice takes the last value. Bytes are numbered from 0 as the MOS
numbers them: on the Compact that is the EEPROM's own address (0 to 127); on the
Master it is the clock chip's RAM, which starts after its 14 clock and control
registers (0 to 49). For example, byte 5 holds the default language ROM's bank
in its top 4 bits and the filing system's in its bottom 4, so on a Master 233
(&E9) makes them banks 14 and 9, for a layout with BASIC in bank 14; byte 10's
bottom 3 bits are the default screen mode. `inspect_hardware`'s `cmos` shows the
chip's contents (on the Master, all 64 of the clock chip's registers, so byte 0
is register 14). A byte the chip does not have, or `cmos` on a model with none,
fails.

### Another OS

`create_machine`'s `os` runs an OS image in place of the model's, named as a ROM
is. It is 16K, or 16K followed by ROMs for the top sideways banks, as jsbeeb's
own are: a Master 128's whole image fills banks 9 to 15, a Compact's 13 to 15.
The model's other ROMs still load below it, and `bank_roms` can fill any bank it
leaves empty. A Master MOS build given as a 16K `os` leaves all of those banks
empty. Give its ROMs for the banks they shipped in, as the MOS pages some of
them by number: its utilities ROM in bank 15, and the bank holding its further
code (14 for MOS 3.20, 9 for 3.50). The CMOS takes the language from bank 12 and
the filing system from bank 9 by default; `cmos` can name others. A fitting's
ROM (ANFS with Econet, ATS with the teletext adaptor, VDFS with a `vdfs_folder`)
goes in the highest bank left after the banks `bank_roms` names, unless
`bank_roms` names its file (`anfs-4.25.rom`, `ats-3.0.rom`) for a bank itself. A
bank the image fills is refused to `bank_roms`. The OS should be of the model's
family (a Master-series MOS on a Master or Compact): nothing checks it, and
`flush_keyboard_buffer` looks for the keyboard buffer where the model's own OS
keeps it. The Atom's OS cannot be replaced.

`create_machine` and `run_until_prompt` wait for the prompt by watching for the
OS's idle address, where it waits for a key. With `os` it is found in the image:
every Master-series MOS waits with BCC, BIT &E6, BPL, and the address is the
BIT's. Where it is not found, such as in a BBC B's OS, give it as `idle_address`
(0xE581 for OS 1.20); without it `create_machine` fails at once, unless
`wait_for_prompt` is false, and `run_until_prompt` fails on the machine it then
makes. `create_machine` reports the address in use as `idle_address`. An OS
under test may stop short of its prompt: create the machine with
`wait_for_prompt: false` and take it from there.

A saved state holds no OS, so `restore_state` puts a state only into a machine
given the same `os` as the one it was saved from. jsbeeb's save files hold none
either, but those from `save_snapshot_file` say which OS it was, and
`load_snapshot_file` refuses one from a machine with another.

### Running to an address

`run_until_address` is a one-off execute breakpoint: it runs until the PC
reaches `address`, stopping before that instruction runs, or gives up after
`timeout_secs` of emulated time (30 by default). `bank` makes it stop only while
that sideways bank is paged in, as `set_breakpoint` does. The response says
whether it got there (`reached`) and why it stopped: `address`, `timeout`, or
`breakpoint` when a breakpoint set with `set_breakpoint` fired first, with the
registers, `cycles_run` and the text output. An execute breakpoint on `address`
itself does not change that: the response is `reached: true` and `address`,
with the `breakpoint` attached. A hit an earlier call left unreported comes back
first as `pending_breakpoint`, with `cycles_run` 0 and nothing run. The next
run starts with the instruction it stopped at.

### Stepping back

Every machine `create_machine` boots keeps a history as it runs, as the jsbeeb
page does for its debugger: 3 recent snapshots, at most one a frame, and 30 more,
at most one a second, each about 130KB on a Master to 200KB on a B (65KB more
with a tube). An Econet or VDFS machine keeps none, as no replay can repeat the
network or the folder. `step_back`, `step_back_out`, `reverse_continue`,
`who_wrote` and `trace` replay from a snapshot before where they look, with what the session put in since
(keys, text from `type_input`, BREAK, `write_memory`, a soft `reset`), and check
that the replay ends where the machine is. Each reports `moved` (or `found` for
`who_wrote`) and, when it cannot go back, a `refusal` saying why, with the
machine left as it was. `history` with `recent: 0, seconds: 0` turns it off;
a hard `reset` and `restore_state` start it afresh.

A replay cannot repeat, and so a step back cannot cross:

- a `load_basic`, which puts the program straight into memory
- a disc or tape change, a write to a disc, or the cassette motor running
- a `write_memory` with `bank` or `shadow`, or a `read_memory` of a device
  register, which can change the device

`reverse_continue` stops where a forward run would have: before the instruction
for an execute breakpoint, after it for a read or write. `who_wrote` looks for
the byte as the machine pages it now, newest stretch first; its `cycle` is where
the writing instruction started, so `step_back` with `to_cycle` goes there. A
write by `write_memory` reports `pc: null`. Keeping history slows a run
somewhat, whatever its sizes; `history` with none buys that back. Coverage
counts what a step back undoes, and counts it again as the machine runs on.

### Code coverage

`start_coverage` counts every instruction the host CPU executes, at whatever
address and, in `&8000`–`&BFFF`, in whichever sideways bank (or on a Master,
ANDY) was paged in, while any tool runs the machine. `stop_coverage` stops
counting and returns a summary rather than the counts:

- `instructions_executed` and `unique_addresses`
- `ranges`: each stretch of code run, from the first to the last instruction
  address in it (addresses no more than 3 bytes apart, the longest 6502
  instruction, count as one stretch), with its `bank` (0 to 15, or `andy`;
  on B-stock and B-MOS0.10, the socket's bank 12 to 15 whatever ROMSEL paged it),
  how many addresses ran and how many times. Past `max_ranges` (100) only the
  busiest are listed, and `ranges_total` says how many there were
- `hot_spots`: the `max_hot_spots` (20) addresses run most often

Starting again discards the counts so far; `restore_state`, `reset` and
`boot_disc` do not, so counting carries on across attempts. `destroy_machine`
stops counting along with the machine. On a Master, code run from HAZEL or
shadow RAM is counted at its plain address. An instruction is counted just
before it runs, so one the machine is stopped at is already in the counts even
if `stop_coverage` comes before it runs, and is counted again when a state
saved at that stop is restored and run on.

### Paged memory

`read_memory` and `save_memory` read whatever the machine has paged in, so
every response carries `paging`: `romsel` as last written; `bank`, the
sideways bank that pages in at `&8000`–`&BFFF` (B-stock and B-MOS0.10 have
four sockets, banks 12 to 15, and ROMSEL's low two bits pick one); and on a
Master `acccon`, whose bit 2 puts shadow RAM at `&3000`–`&7FFF`. To
sample a particular bank regardless, pass `bank` (0–15, or 12–15 on B-stock
and B-MOS0.10) or, on a Master, `shadow` (true for shadow RAM, false for
main); the map is put back afterwards.
`write_memory` takes the same two.

### Checkpointing with save_state

Booting is the slow part of a session, so snapshot a prepared machine once and
restore it between attempts rather than creating a new one each time:

```
create_machine → (load disc, set things up) → save_state → { state_id }
  ↳ try something → restore_state → try something else → restore_state → ...
```

The snapshot covers CPU, RAM, sideways RAM, video, sound chip, discs and tube.
Memory, registers and the cycle count rewind on restore; breakpoints and the
frame counter deliberately carry on. So does the tape: a state saved before a
`CHAIN""` restores with the tape already past the program, so `load_tape` it
again to read it a second time. Econet's file server isn't in the snapshot
either, so a Master restored from one may need to log on again.

A state saved where an execute breakpoint or `run_until_address` stopped the
machine runs on past that instruction when next run, as the machine it came from
would have. Read and write breakpoints stop after their instruction has run, so
a state saved at one, like any other state, stops at an execute breakpoint on
its PC straight away.

Snapshots stay on the server and only their IDs cross the connection, so they
are cheap to pass around but must be freed with `delete_state` when finished —
they outlive the session they came from. The server holds at most 100 of them
(roughly 0.4MB each) and refuses a further `save_state` rather than evicting one
you may be about to restore. That is also what lets one state seed
several machines: `restore_state` accepts any session of the same model,
given the same `os` (named the same way) and fitted the same way (tube, Econet,
station number, VideoNuLA, teletext adaptor, CPU multiplier, and whether it
serves a VDFS folder), so a single starting point can be run forward in
parallel. Sideways ROMs come with the state, replacing the target's own.

To carry a machine to or from jsbeeb's web page, use `save_snapshot_file` and
`load_snapshot_file` instead: they write and read the page's own save file. A
disc loaded by `image_ref` is named in it by that reference, so the page can
fetch it again; one loaded by `image_path` is carried whole. The page saves
gzipped `.json.gz` files; `load_snapshot_file` takes those or plain JSON, and
`save_snapshot_file` gzips when the path ends `.gz`.

### Composable keyboard control

The `key_down`, `key_up`, and `reset` tools are low-level primitives that can be
composed for full manual control. For example, to autoboot a disc:

```
key_down SHIFT → reset → run_for_cycles (1s) → key_up SHIFT → run_until_prompt
```

Or use `reset` with `autoboot: true` / `boot_disc` / `run_disc` for common cases.
These hold SHIFT only until drive 0 starts, and fail, saying why, when the MOS
does not ask for a boot (a machine configured to boot on BREAK takes SHIFT to
mean the opposite) or the drive never starts, so a disc that does not autoboot
is told apart from a boot that never happened.

Games read the keyboard matrix directly rather than through the OS, by internal
key number (what `OSBYTE 121` takes). `key_down` and `key_up` accept `internal`,
a negative `inkey` number, or `col` and `row`, so a test can press exactly the
key the game's constant names; the response gives the name and numbers of the
matrix key that moved, which also measures what a name maps to.

A breakpoint that fires part way through `type_input` leaves the rest of the
text still to be typed, and the typist keeps the keyboard until it is. Until
then `key_down` and `key_up` refuse rather than dropping the key, and the
step-back tools and `who_wrote` refuse too, as no replay can put back the text
still to come. `reset` and `boot_disc` drop the pending text themselves, and
`restore_state` drops it as soon as the machine runs on. `keyboard_state` shows what is
held and whether typing is pending, and `release_all_keys` clears both.

**Key names** are the machine's own, the same ones `keyboard_state` reports,
and every press lands on the keyboard matrix directly with no host keyboard
layout in between. On a BBC: `SHIFT`, `CTRL`, `RETURN`, `SPACE`, `DELETE`,
`ESCAPE`, `TAB`, `CAPSLOCK`, `SHIFTLOCK`, `COPY`, `UP`, `DOWN`, `LEFT`,
`RIGHT`, `F0`–`F9`, `A`–`Z`, `K0`–`K9` for the digits, the engraved
punctuation keys (`COMMA`, `PERIOD`, `SLASH`, `MINUS`, `SEMICOLON_PLUS`,
`COLON_STAR`, `AT`, `LEFT_SQUARE_BRACKET`, `RIGHT_SQUARE_BRACKET`,
`UNDERSCORE_POUND`, `HAT_TILDE`, `PIPE_BACKSLASH`) and the Master's numpad
(`NUMPAD0`–`NUMPAD9`, `NUMPADENTER`, etc.). The Atom has its own set (`REPT`,
`LOCK`, `COPY`, `MINUS_EQUALS`, etc.); an unknown name is refused with the
full list for the model.

## What works

- ✅ BBC BASIC programs (tokenised and loaded directly into memory)
- ✅ Text output capture (position, colour, mode)
- ✅ Screenshots (real Video chip output → PNG via `sharp`)
- ✅ Memory read/write
- ✅ CPU register inspection
- ✅ BBC B (8271 and 1770, a stock B with four ROM sockets and no sideways RAM, and one with MOS 0.10) and Master 128 models, booting DFS, ADFS or (with `econet`) ANFS, and the Acorn Atom
- ✅ Multiple concurrent sessions
- ✅ Econet, with a file server a Master can log on to (`*NET`, then `*I AM SYST`); a BBC B gets the network
  hardware but no NFS ROM
- ✅ Whole-machine state snapshots (checkpoint once, restore between attempts)
- ✅ Disc image loading and autoboot: `.ssd`/`.dsd`/`.adf` files and zips, discs from the
  Stairway to Hell and BBC disc archives, the Bitshifters' demos, `github:` repos and any
  `http(s):` URL, into either drive
- ✅ Tapes: `.uef` files and zips, from a file or a URL
- ✅ Low-level keyboard control (key_down/key_up)
- ✅ Extra sideways ROMs, in the free banks or the banks named
- ✅ A host folder as the BBC's VDFS filing system
- ✅ Breakpoints on execute, read or write, optionally only while a given sideways bank is paged in
- ✅ Running to an address, and code coverage by address and sideways bank

### VDFS

`create_machine` with `vdfs_folder` serves that folder (an absolute path) to the
BBC as its VDFS filing system: the folder is the BBC's `$`, its files are the
BBC's files, and what the BBC saves lands in it, with `.inf` files for load and
execution addresses. `type_input` `*VDFS` selects it, as the DFS or ADFS keeps
the boot. Everything the BBC has written, open files included, is in the folder
by the time each call on the session returns, so it can be read straight away.
Not on the Atom or the B with MOS 0.10.

## Known limitations

- **No assembler built in**: to run machine code, poke it via `write_memory`
  and `CALL` it from BASIC, or use the BBC's own inline assembler in BASIC.
- **Sound**: the sound chip runs but produces no audio output (headless mode).

## Architecture

```
server.js   # MCP server — tool definitions, session store
examples/   # Standalone scripts demonstrating MachineSession directly
```

`MachineSession` lives in jsbeeb itself (`src/machine-session.js`) and is
imported from the package's root, `jsbeeb`. It wraps jsbeeb's `TestMachine`
with a real `Video` instance (full video chip into a 1024×625 RGBA
framebuffer), VDU text capture, and screenshot support via `sharp`.

Framebuffer snapshots are taken inside the `paint_ext` vsync callback (before
the buffer is cleared), ensuring screenshots always show a complete frame. The
same callback drives `run_frames`, which halts the CPU on the paint itself
rather than after a cycle count — a frame is 40000 cycles with interlace on but
39936 with it off, so a fixed cycle step drifts against the display and makes a
sprite caught mid-redraw look like a bug in the program under test.
