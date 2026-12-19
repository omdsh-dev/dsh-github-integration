// Exercise public extension points in the actual npm host, without a model or account.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const root = resolve(import.meta.dirname, '..')
const host = resolve(process.env.DSH_BIN || 'node_modules/@deepseek-ai/dsh/lib/bin.js')
const version = '0.3.0-rc.4'
const home = await mkdtemp(join(tmpdir(), 'dsh-discovery-'))
const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, DSH_HOME: home,
  DSH_TELEMETRY_DISABLED: '1', CI: '1', LANG: 'en_US.UTF-8' }
const profile = join(home, 'profiles', 'discovery')
const probe = join(home, 'probe.mjs')
const skills = ['github-issue-pr']
const dirs = [join(root, 'plugins', 'github-integration', '.dsh-plugin', 'skills')]
try {
  const options = { env, cwd: home, timeout: 45000 }
  assert.equal((await run(process.execPath, [host, '--version'], options)).stdout.trim(), version)
  await mkdir(profile, { recursive: true })
  await writeFile(join(profile, 'package.json'), JSON.stringify({
    private: true, name: 'discovery-test', dependencies: {}, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } },
  }))
  const rows = []
  rows.push({ id: 'discovery-probe', name: pathToFileURL(probe).href })
  await writeFile(join(profile, 'cordis.patch.yml'), JSON.stringify([
    { id: 'skill-filesystem', disabled: false, config: { customSkillDirs: dirs, watch: false } },
    { insert: rows },
  ]))
  await writeFile(probe, `
    import assert from 'node:assert/strict'
    export const inject = ['skills']
    export async function apply(ctx) {
      try {
        let available = []
        for (let attempt = 0; attempt < 100; attempt++) {
          available = await ctx.skills.list()
          if (${JSON.stringify(skills)}.every(name => available.some(item => item.name === name))) break
          await new Promise(resolve => setTimeout(resolve, 50))
        }
        for (const name of ${JSON.stringify(skills)}) {
          assert(available.some(skill => skill.name === name), name + ' missing from discovery')
          const item = await ctx.skills.get(name)
          assert(item.description && item.content.trim().length > 0, name + ' missing content')
          // Check what the host actually serves. This Skill has no bundled GitHub provider.
          const text = item.content
          const preview = text.indexOf('只读预览与写入范围')
          const write = text.indexOf('github_pr_create')
          assert(preview >= 0 && write > preview, 'preview guidance must precede write examples')
          const guidance = text.slice(preview, write)
          assert(guidance.includes('展示草稿后停止'))
          assert(guidance.includes('只执行用户已明确授权的写入'))
          assert(guidance.includes('Creating a PR does not authorize upstream comments.'))
          assert(guidance.includes('github_issue_list'))
        }
        console.log('DSH_DISCOVERY_OK')
        process.exit(0)
      } catch (error) { console.error(error.message); process.exit(1) }
    }
  `)
  const result = await run(process.execPath, [host, '--profile', 'discovery'], options)
  assert.match(result.stdout, /DSH_DISCOVERY_OK/, result.stderr.slice(-1500))
  console.log('DSH', version, 'verified Skill count', skills.length)
} finally {
  await rm(home, { recursive: true, force: true })
}
