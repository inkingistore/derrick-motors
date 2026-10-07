#!/bin/sh
echo "node=$(node -v) npm=$(npm -v)"
echo "NODE_OPTIONS=[$NODE_OPTIONS]"
echo "execArgv=$(node -p 'process.execArgv')"
echo "which node: $(command -v node)"
echo "type node: $(type node)"
echo "PATH=$PATH"
echo "== grep node_modules =="
grep -rl 'Multiple entrypoints found' node_modules 2>/dev/null | head -5
grep -rl 'local user-provided' node_modules 2>/dev/null | head -5
echo "== grep system =="
grep -rls 'local user-provided' /usr/local/lib/node_modules /usr/local/bin /vercel/build 2>/dev/null | head -8
echo "== clean-env tsc =="
env -u NODE_OPTIONS node ./node_modules/typescript/bin/tsc -p tsconfig.json
echo "clean tsc exit=$?"
echo "== plain tsc =="
node ./node_modules/typescript/bin/tsc -p tsconfig.json
echo "plain tsc exit=$?"
echo "== probe done =="
exit 0
