#!/bin/sh
# Runs every suite at once on the same recent Gnosis block. Fails if any suite fails.
# Saves the counts to web/dist/test-run.json, so the page never shows a number typed by hand.
# The npm wrappers return success even when tests fail, so call the real programs.
foundry() { tool=$1; shift; "$(ls node_modules/@foundry-rs/$tool-*/bin/$tool | head -1)" "$@"; }
rm -f web/dist/test-run.json
export GNOSIS_RPC_URL="${GNOSIS_RPC_URL:-https://rpc.gnosischain.com}"
if [ -z "$FORK_BLOCK" ]; then
  head=$(foundry cast block-number --rpc-url "$GNOSIS_RPC_URL") || exit 1
  FORK_BLOCK=$((head - 5))
fi
export FORK_BLOCK
echo "Gnosis fork at block $FORK_BLOCK"
foundry forge build >/dev/null || exit 1
logs=$(mktemp -d) || exit 1
trap 'rm -rf "$logs"' EXIT
pids=
for suite in PlaceholderTest KlerosTest LeakageTest LeakageKlerosTest; do
  foundry forge test --match-contract "^$suite\$" >"$logs/$suite" 2>&1 & pids="$pids $!"
done
failed=0
for pid in $pids; do wait "$pid" || failed=1; done
cat "$logs"/*
node scripts/save-test-run.mjs $failed "$logs"/* || failed=1
[ $failed = 0 ] && echo "ALL PASSED" || echo "FAILED"
exit $failed
