import { copyFileSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('../', import.meta.url)))
execFileSync(process.execPath, ['scripts/build.mjs'], { stdio: 'inherit' })
mkdirSync('vercel-public', { recursive: true })
copyFileSync('dist/AEGIS.html', 'vercel-public/index.html')
copyFileSync('dist/Motion Lab.html', 'vercel-public/lab.html')
console.log('Prepared vercel-public/index.html and vercel-public/lab.html')
