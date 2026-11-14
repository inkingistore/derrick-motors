$ErrorActionPreference = 'Stop'

Write-Host 'Installing locked dependencies...'
npm ci
if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' }

Write-Host 'Running TypeScript typecheck...'
npm run typecheck
if ($LASTEXITCODE -ne 0) { throw 'Typecheck failed' }

Write-Host 'Running full Vitest suite...'
npm test
if ($LASTEXITCODE -ne 0) { throw 'Vitest suite failed' }

if ($env:TEST_DATABASE_URL) {
    Write-Host 'Running real PostgreSQL verification (the test config rejects non-loopback targets)...'
    npm run test:postgres
    if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL verification failed' }
} else {
    Write-Warning 'TEST_DATABASE_URL is not set. PostgreSQL verification was skipped; set it to a disposable loopback database and run npm run test:postgres.'
}

Write-Host 'Building the production bundle...'
npm run build
if ($LASTEXITCODE -ne 0) { throw 'Production build failed' }

Write-Host 'Local verification completed.'
