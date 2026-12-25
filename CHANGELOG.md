# Changelog

## [4.12.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v4.11.1...v4.12.0) (2026-12-25)


### Features

* let run_basic and run_disc take create_machine's machine options ([#103](https://github.com/mattgodbolt/jsbeeb-mcp/issues/103)) ([749cce4](https://github.com/mattgodbolt/jsbeeb-mcp/commit/749cce4380b3b5d551767b3b8118af028ab3c792))

## [4.11.1](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v4.11.0...v4.11.1) (2026-12-23)


### Bug Fixes

* **deps:** bump @modelcontextprotocol/sdk ([#98](https://github.com/mattgodbolt/jsbeeb-mcp/issues/98)) ([5038280](https://github.com/mattgodbolt/jsbeeb-mcp/commit/5038280171e49bc3b5caea9f6b6c0db792a9d930))
* **deps:** bump jsbeeb from 3.1.0 to 3.4.0 ([#100](https://github.com/mattgodbolt/jsbeeb-mcp/issues/100)) ([9f1d8b5](https://github.com/mattgodbolt/jsbeeb-mcp/commit/9f1d8b527cecef60bfb91998a0294f835c0cd818))
* **deps:** jsbeeb 3.5.0 ([#102](https://github.com/mattgodbolt/jsbeeb-mcp/issues/102)) ([3760f6c](https://github.com/mattgodbolt/jsbeeb-mcp/commit/3760f6cffc9bad672b9117e5a47ee8c4308cf05c))

## [4.11.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v4.10.0...v4.11.0) (2026-12-12)


### Features

* save and load snapshot files on the Atom, on jsbeeb 3.1's public API ([#94](https://github.com/mattgodbolt/jsbeeb-mcp/issues/94)) ([c9998f6](https://github.com/mattgodbolt/jsbeeb-mcp/commit/c9998f6a453289eb5d9b18cf050953be1c040118))

## [4.10.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v4.9.0...v4.10.0) (2026-12-08)


### Features

* create_machine can return a machine without waiting for its prompt ([ea4950c](https://github.com/mattgodbolt/jsbeeb-mcp/commit/ea4950ced6f1a1cd2a8f26db16ac24f1e03ae646))
* create_machine can return a machine without waiting for its prompt ([5486a8f](https://github.com/mattgodbolt/jsbeeb-mcp/commit/5486a8f1c43c73a7f258eb37bd23bd4fbc06bbbe))
* create_machine runs an OS image of the caller's, waiting at its idle address ([c4dc76c](https://github.com/mattgodbolt/jsbeeb-mcp/commit/c4dc76c8668a8f73d42bace43b1a8af95d0c9969))
* create_machine runs an OS image of the caller's, waiting at its idle address ([576d632](https://github.com/mattgodbolt/jsbeeb-mcp/commit/576d6324879f58e41f9f298496cfee8dc31195a5))


### Bug Fixes

* create_machine reads the idle address once, and its docs say what os leaves to the caller ([2e8f69f](https://github.com/mattgodbolt/jsbeeb-mcp/commit/2e8f69fc2d68631780c0b186daaa5a42ce29a04f))
* create_machine refuses a boot timeout of no time, and says what wait_for_prompt leaves out ([818e7b6](https://github.com/mattgodbolt/jsbeeb-mcp/commit/818e7b6b233ab0351582832f445aa757e08da8b1))
* create_machine rewords only a boot that ran out of time ([580f8f0](https://github.com/mattgodbolt/jsbeeb-mcp/commit/580f8f00b2ec727a9a39844b51c2f0312efd2b67))

## [4.9.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v4.8.1...v4.9.0) (2026-12-07)


### Features

* adopt jsbeeb 2.30.0: co-processor choice, CMOS bytes, page snapshot files ([#86](https://github.com/mattgodbolt/jsbeeb-mcp/issues/86)) ([a5d0fc8](https://github.com/mattgodbolt/jsbeeb-mcp/commit/a5d0fc81c365ecc549336bc8976a8d9a78a7325e))


### Bug Fixes

* save_snapshot_file reports the bytes it wrote, gzipped or not ([#88](https://github.com/mattgodbolt/jsbeeb-mcp/issues/88)) ([1a6222e](https://github.com/mattgodbolt/jsbeeb-mcp/commit/1a6222e1aa96a1c26497dd9f8555ff264d9058a6))

## [4.8.1](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v4.8.0...v4.8.1) (2026-12-04)


### Bug Fixes

* **deps:** update jsbeeb to 2.28.3 ([#81](https://github.com/mattgodbolt/jsbeeb-mcp/issues/81)) ([a19fc4b](https://github.com/mattgodbolt/jsbeeb-mcp/commit/a19fc4b6c6b893b8909e6e93edd96e4bbf51ba26))

## [4.8.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v4.7.0...v4.8.0) (2026-11-29)


### Features

* expose VDFS, trace, teletext adaptor and CPU multiplier; autoboot via the session ([#79](https://github.com/mattgodbolt/jsbeeb-mcp/issues/79)) ([3d4a363](https://github.com/mattgodbolt/jsbeeb-mcp/commit/3d4a3637e8e4e150bf98f95904db22b47b080ba8))


### Bug Fixes

* **deps:** bump jsbeeb from 2.25.0 to 2.26.0 ([#75](https://github.com/mattgodbolt/jsbeeb-mcp/issues/75)) ([2219f8e](https://github.com/mattgodbolt/jsbeeb-mcp/commit/2219f8e7dd9360421ad5599b3ecd42e0fc42a96d))
* **deps:** update jsbeeb to 2.28.1, sharp to 0.35.6, lint-staged to 17.6.3 ([#78](https://github.com/mattgodbolt/jsbeeb-mcp/issues/78)) ([745e030](https://github.com/mattgodbolt/jsbeeb-mcp/commit/745e0300c2ae6b1f007f27874f34a298286977fd))
* **deps:** update jsbeeb to 2.28.2 ([#80](https://github.com/mattgodbolt/jsbeeb-mcp/issues/80)) ([4877155](https://github.com/mattgodbolt/jsbeeb-mcp/commit/48771553c1d767d6c72d86e58e7b642d9af28884))

## [4.7.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v4.6.0...v4.7.0) (2026-11-19)


### Features

* pass jsbeeb's breakpoint options through, and list, update and drain them ([#73](https://github.com/mattgodbolt/jsbeeb-mcp/issues/73)) ([8b93c67](https://github.com/mattgodbolt/jsbeeb-mcp/commit/8b93c67b3acc40da6f029d4853c070a97a6aab3e))

## [4.6.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v4.5.0...v4.6.0) (2026-11-19)


### Features

* add inspect_hardware, a side-effect-free read of every device's state ([#71](https://github.com/mattgodbolt/jsbeeb-mcp/issues/71)) ([ec316f3](https://github.com/mattgodbolt/jsbeeb-mcp/commit/ec316f3b76d5ebc4abe43be829dc330048366880))

## [4.5.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v4.4.0...v4.5.0) (2026-11-08)


### Features

* step back, step back out, reverse continue and who wrote, from the history each machine now keeps ([#65](https://github.com/mattgodbolt/jsbeeb-mcp/issues/65)) ([4d669a6](https://github.com/mattgodbolt/jsbeeb-mcp/commit/4d669a6c878eab2318469bb8c8bf9485ee5e7ff3))


### Bug Fixes

* **deps:** bump @modelcontextprotocol/sdk ([#63](https://github.com/mattgodbolt/jsbeeb-mcp/issues/63)) ([05d94cd](https://github.com/mattgodbolt/jsbeeb-mcp/commit/05d94cd0e6e16c5fe64738cc1ffb561fa1f415cf))

## [4.4.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v4.3.0...v4.4.0) (2026-10-28)


### Features

* fit sideways ROMs with create_machine, and credit coverage to the bank a four-socket B pages ([#60](https://github.com/mattgodbolt/jsbeeb-mcp/issues/60)) ([d0f7551](https://github.com/mattgodbolt/jsbeeb-mcp/commit/d0f7551be99671dacb9fecaff4bf6b430fdc6e37))

## [4.3.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v4.2.1...v4.3.0) (2026-10-19)


### Features

* fit a VideoNuLA with create_machine's video_nula ([#58](https://github.com/mattgodbolt/jsbeeb-mcp/issues/58)) ([253c6d1](https://github.com/mattgodbolt/jsbeeb-mcp/commit/253c6d14b027bd14314aff4824aad102225bdbd2))


### Bug Fixes

* **deps:** bump jsbeeb to 2.10.0 ([#56](https://github.com/mattgodbolt/jsbeeb-mcp/issues/56)) ([d68b01f](https://github.com/mattgodbolt/jsbeeb-mcp/commit/d68b01f2f8001155c475c9d362974a5c3112dd37))
* **deps:** bump zod ([#55](https://github.com/mattgodbolt/jsbeeb-mcp/issues/55)) ([61fe576](https://github.com/mattgodbolt/jsbeeb-mcp/commit/61fe576ab68a988859194873e088b580f7b71a33))

## [4.2.1](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v4.2.0...v4.2.1) (2026-10-18)


### Bug Fixes

* follow up [#52](https://github.com/mattgodbolt/jsbeeb-mcp/issues/52)'s review: run_until_address's pending result, coverage tests and docs ([#53](https://github.com/mattgodbolt/jsbeeb-mcp/issues/53)) ([82276be](https://github.com/mattgodbolt/jsbeeb-mcp/commit/82276be09d06a6278ebfaea3e09ce60d5ae1b0ef))

## [4.2.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v4.1.0...v4.2.0) (2026-10-18)


### Features

* fit Econet and choose the station number, and restore a state only into a machine fitted alike ([#49](https://github.com/mattgodbolt/jsbeeb-mcp/issues/49)) ([32afbb9](https://github.com/mattgodbolt/jsbeeb-mcp/commit/32afbb94acab683a69bb58db71a182c54b5a675a))
* run_until_address and code coverage, on jsbeeb 2.8.0 ([#52](https://github.com/mattgodbolt/jsbeeb-mcp/issues/52)) ([ce9f64e](https://github.com/mattgodbolt/jsbeeb-mcp/commit/ce9f64ebcba2b7d1edb77027128ca6f8a33f66fb))


### Bug Fixes

* keep jsbeeb's log lines off the MCP's stdout ([#51](https://github.com/mattgodbolt/jsbeeb-mcp/issues/51)) ([5f0a7bc](https://github.com/mattgodbolt/jsbeeb-mcp/commit/5f0a7bcc95c074e7e64de944ee23fec160e35a4e))

## [4.1.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v4.0.1...v4.1.0) (2026-10-14)


### Features

* load tapes, flush the keyboard buffer, and break in one sideways bank ([#48](https://github.com/mattgodbolt/jsbeeb-mcp/issues/48)) ([3cecba8](https://github.com/mattgodbolt/jsbeeb-mcp/commit/3cecba8d40875722c894c5477bed1e809cb7f1a2))


### Bug Fixes

* **deps:** bump @modelcontextprotocol/sdk ([#45](https://github.com/mattgodbolt/jsbeeb-mcp/issues/45)) ([1627348](https://github.com/mattgodbolt/jsbeeb-mcp/commit/16273489c01ea5faa04ced8d9f961c22e0529039))
* **deps:** bump the production-dependencies group across 1 directory with 2 updates ([#44](https://github.com/mattgodbolt/jsbeeb-mcp/issues/44)) ([1bb2dda](https://github.com/mattgodbolt/jsbeeb-mcp/commit/1bb2dda53de7b0f01ec2c06e6ccfff89d5846f6c))
* **deps:** bump zod ([#38](https://github.com/mattgodbolt/jsbeeb-mcp/issues/38)) ([2178fd1](https://github.com/mattgodbolt/jsbeeb-mcp/commit/2178fd1c34afc6d390aa63bd63d491967cb68fa1))

## [4.0.1](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v4.0.0...v4.0.1) (2026-09-23)


### Bug Fixes

* **deps:** require jsbeeb 2.3.1 ([#40](https://github.com/mattgodbolt/jsbeeb-mcp/issues/40)) ([c8184e4](https://github.com/mattgodbolt/jsbeeb-mcp/commit/c8184e4034165a704be498c526648d7fffee31da))

## [4.0.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v3.4.0...v4.0.0) (2026-09-13)


### ⚠ BREAKING CHANGES

* key names are those of the BBC or Atom keyboard matrix, as keyboard_state reports them. CAPS_LOCK, BACKSPACE, bare digits, QUOTE, OPEN_BRACKET, CLOSE_BRACKET, SEMICOLON, EQUALS, BACKSLASH and BACKTICK are gone, replaced by CAPSLOCK, DELETE, K0-K9, COLON_STAR, LEFT_SQUARE_BRACKET, RIGHT_SQUARE_BRACKET, SEMICOLON_PLUS, HAT_TILDE, PIPE_BACKSLASH and AT. An unknown name is refused with the model's full list.

### Features

* key_down and key_up take the machine's own key names, on jsbeeb 2.0.0 ([#36](https://github.com/mattgodbolt/jsbeeb-mcp/issues/36)) ([e46209a](https://github.com/mattgodbolt/jsbeeb-mcp/commit/e46209a19db55bf309a41f0f40b2a6338d309c98))

## [3.4.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v3.3.0...v3.4.0) (2026-09-07)


### Features

* key_down and key_up take a BBC internal key number, an INKEY number, or a matrix position ([#34](https://github.com/mattgodbolt/jsbeeb-mcp/issues/34)) ([3c376ba](https://github.com/mattgodbolt/jsbeeb-mcp/commit/3c376bad9732e8811981a4f492c76c8b291a06e0))
* keyboard_state and release_all_keys, and typing a breakpoint interrupted no longer swallows the SHIFT of an autoboot ([#33](https://github.com/mattgodbolt/jsbeeb-mcp/issues/33)) ([080e02d](https://github.com/mattgodbolt/jsbeeb-mcp/commit/080e02d04abdf73a2b659794f850f02a367fb7d1))
* read_memory and save_memory report which bank they read, and can be pointed at a bank or shadow RAM ([#35](https://github.com/mattgodbolt/jsbeeb-mcp/issues/35)) ([9df03d9](https://github.com/mattgodbolt/jsbeeb-mcp/commit/9df03d9d7869e8b5b7c4ae12e31b2fec67353873))


### Bug Fixes

* run_for_cycles runs on from a breakpoint and reports the cycles it ran ([#30](https://github.com/mattgodbolt/jsbeeb-mcp/issues/30)) ([2882496](https://github.com/mattgodbolt/jsbeeb-mcp/commit/28824962cbec05abce6ccca9f9c14afc913a9e81))
* the run after a breakpoint stop no longer overruns, on jsbeeb 1.25.0 ([#32](https://github.com/mattgodbolt/jsbeeb-mcp/issues/32)) ([b2156c9](https://github.com/mattgodbolt/jsbeeb-mcp/commit/b2156c9ea6867d2876f1190385046c3f16de8d25))

## [3.3.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v3.2.0...v3.3.0) (2026-09-06)


### Features

* load discs from the archives, by URL and into either drive, on jsbeeb 1.24 ([#22](https://github.com/mattgodbolt/jsbeeb-mcp/issues/22)) ([67a83f4](https://github.com/mattgodbolt/jsbeeb-mcp/commit/67a83f432cf259d01c542059ee67c5f264fddfed))
* offer the Acorn Atom in create_machine, run_disc and run_basic ([#24](https://github.com/mattgodbolt/jsbeeb-mcp/issues/24)) ([4cff3eb](https://github.com/mattgodbolt/jsbeeb-mcp/commit/4cff3eb2bd2122405c699f7b9c26764dd57128a7))

## [3.2.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v3.1.0...v3.2.0) (2026-08-30)


### Features

* add save_state and restore_state ([#21](https://github.com/mattgodbolt/jsbeeb-mcp/issues/21)) ([7371696](https://github.com/mattgodbolt/jsbeeb-mcp/commit/7371696cafc10b51d3b48372a479487cd55293d3))


### Bug Fixes

* update jsbeeb to 1.21.0, and only offer models jsbeeb actually has ([#19](https://github.com/mattgodbolt/jsbeeb-mcp/issues/19)) ([629acb6](https://github.com/mattgodbolt/jsbeeb-mcp/commit/629acb6e69967bd315267a2cf46e81be624bd265))

## [3.1.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v3.0.0...v3.1.0) (2026-08-14)


### Features

* add run_frames, and report the frame counter ([#16](https://github.com/mattgodbolt/jsbeeb-mcp/issues/16)) ([9c980f2](https://github.com/mattgodbolt/jsbeeb-mcp/commit/9c980f249a51af688819bf78c7893389495e84ee))


### Bug Fixes

* update jsbeeb to 1.17.1 ([121d8fc](https://github.com/mattgodbolt/jsbeeb-mcp/commit/121d8fc9760461f386b9a0db72ec0ab396c24e9a))

## [3.0.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v2.1.0...v3.0.0) (2026-08-02)


### ⚠ BREAKING CHANGES

* requires Node >=24.15.0, up from >=22, to match the engine declared by jsbeeb 1.15.0.

### Features

* add tube option to create_machine (65C02 second processor) ([#10](https://github.com/mattgodbolt/jsbeeb-mcp/issues/10)) ([3784b2a](https://github.com/mattgodbolt/jsbeeb-mcp/commit/3784b2a277354c85ac271236cfa56a27c6fc9253))
* update to jsbeeb 1.15, add CI and dependabot ([#11](https://github.com/mattgodbolt/jsbeeb-mcp/issues/11)) ([3dfbe8b](https://github.com/mattgodbolt/jsbeeb-mcp/commit/3dfbe8bb40483447d291936a4a7cabefb755b126))


### Bug Fixes

* **deps:** bump zod in the production-dependencies group ([#13](https://github.com/mattgodbolt/jsbeeb-mcp/issues/13)) ([5f0a635](https://github.com/mattgodbolt/jsbeeb-mcp/commit/5f0a6352b5f241af6a342c40df1a194597d1d663))
* describe the tube option's actual clock speed ([#14](https://github.com/mattgodbolt/jsbeeb-mcp/issues/14)) ([639e6b7](https://github.com/mattgodbolt/jsbeeb-mcp/commit/639e6b768aeb1ac04a1aec7ec4ed92d1bce3545d))

## [2.1.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v2.0.0...v2.1.0) (2026-03-17)


### Features

* Fix breakpoints, add disassembler ([2bd4d81](https://github.com/mattgodbolt/jsbeeb-mcp/commit/2bd4d81418b5e91306cb0e0ad9f4e18f2d93f8b7))

## [2.0.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v1.2.1...v2.0.0) (2026-03-16)


### ⚠ BREAKING CHANGES

* set_breakpoint no longer runs the emulator. It installs a persistent breakpoint hook and returns immediately. run_for_cycles now resets hit flags before running and includes breakpoint hit info (with registers) in the response when one fires.

### Features

* redesign set_breakpoint as install-only, add clear_breakpoint ([23f94e5](https://github.com/mattgodbolt/jsbeeb-mcp/commit/23f94e5b732f8a6d5d9bafa08a5250668b5b4ca1))

## [1.2.1](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v1.2.0...v1.2.1) (2026-03-15)


### Bug Fixes

* update lockfile for jsbeeb 1.5.0 ([e38341f](https://github.com/mattgodbolt/jsbeeb-mcp/commit/e38341f50d6ea9130b6d1a0ac39f8c736089f080))

## [1.2.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v1.1.1...v1.2.0) (2026-03-15)


### Features

* add sound chip debugging tools ([2df70d0](https://github.com/mattgodbolt/jsbeeb-mcp/commit/2df70d03dbe77e6a8545277d43c25a586b099a04))

## [1.1.1](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v1.1.0...v1.1.1) (2026-02-23)


### Bug Fixes

* don't wait for prompt after disc autoboot ([02ba3e6](https://github.com/mattgodbolt/jsbeeb-mcp/commit/02ba3e61e10254c106b7f27c04b4fc700d450f05))

## [1.1.0](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v1.0.1...v1.1.0) (2026-02-23)


### Features

* add key_down, key_up, reset, boot_disc, and run_disc tools ([af798cc](https://github.com/mattgodbolt/jsbeeb-mcp/commit/af798cc33a370397e99d2a99fe07f9ea452a0473))

## [1.0.1](https://github.com/mattgodbolt/jsbeeb-mcp/compare/v1.0.0...v1.0.1) (2026-02-23)


### Bug Fixes

* require jsbeeb ^1.3.3 so ROMs are included when installed from npm ([593aad8](https://github.com/mattgodbolt/jsbeeb-mcp/commit/593aad875750c7b0c59040f128f4d40510577a53))

## 1.0.0 (2026-02-23)


### Features

* add npm publish via release-please and npx support ([643bdf2](https://github.com/mattgodbolt/jsbeeb-mcp/commit/643bdf28b51d0a60cfccebe2d460a2b738fc7fdb))
* initial jsbeeb MCP server ([2550c91](https://github.com/mattgodbolt/jsbeeb-mcp/commit/2550c91f9aba3c9a97b2279bcd00b767ae33817b))
