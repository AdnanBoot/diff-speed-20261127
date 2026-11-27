# diff-speed-20261127

[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![Rank](https://make.fun/badge/diff-speed-01-run-20261126/AdnanBoot/diff-speed-20261127/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![Reward](https://make.fun/badge/diff-speed-01-run-20261126/AdnanBoot/diff-speed-20261127/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

Fast, dependency-free ES module drop-in for `makefun-diff` 1.0.0 for the [make.fun diff-speed-01-run-20261126](https://make.fun/bounty/diff-speed-01-run-20261126) bounty.

## Design

- **Line interning**: Per-case `Map` maps each unique line (including trailing `\n` or absence thereof) to a dense 32-bit integer ID (`Int32Array`).
- **Prefix/suffix trimming**: Trims longest common prefix and suffix on integer IDs before running Myers.
- **Exact Myers search**: Uses L1-cache-sized `Int32Array` row buffers, sentinel-terminated arrays to avoid bounds checks in the snake loop, 1 MB trace slabs for `d < 8192`, and checkpointed recomputation (`step = 64`) for `d >= 8192` to bound memory well below 1024 MB while preserving the exact `byDeletion >= byInsertion` tie-break.
- **Patch rendering**: Assembles hunks (`CONTEXT = 3`, merged when `<= 6` kept lines apart) into a flat array and joins once.
