#!/bin/sh
# Mutation test: remove the nonce increment from a COPY of the contract, prove the suite fails,
# and report. The real source file is never modified (the mutant lives in /tmp inside the container).
set -eu
OUT=/evidence/mutation
mkdir -p "$OUT"
rm -rf /tmp/mut && cp -R /work /tmp/mut && rm -rf /tmp/mut/out /tmp/mut/cache
cd /tmp/mut
LINE='nonces[auth.owner] = expectedNonce + 1;'
grep -qF "$LINE" src/AndxVault.sol || { echo "mutation target not found" >&2; exit 2; }
sed -i "s/nonces\[auth.owner\] = expectedNonce + 1;/\/\/ MUTANT: nonce increment removed/" src/AndxVault.sol
diff -u /work/src/AndxVault.sol src/AndxVault.sol > "$OUT/mutant.diff" || true
if forge test > "$OUT/mutant-forge-test.txt" 2>&1; then
  echo "MUTANT SURVIVED: test suite did not detect the missing nonce increment" | tee "$OUT/result.txt"
  exit 1
fi
FAILED=$(grep -c '^\[FAIL' "$OUT/mutant-forge-test.txt" || true)
echo "MUTANT KILLED: $FAILED failing tests with the nonce increment removed (source restored: never modified)" | tee "$OUT/result.txt"
grep '^\[FAIL' "$OUT/mutant-forge-test.txt" | cut -c1-160 >> "$OUT/result.txt" || true
