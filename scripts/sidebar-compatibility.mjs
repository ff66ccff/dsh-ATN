/** Reviewed provider versions; the optional peer must describe exactly this set. */
import ts from 'typescript'
import { existsSync } from 'node:fs'
import { readFile, mkdir, mkdtemp, stat } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { isAbsolute, resolve } from 'node:path'

export const VERIFIED_SIDEBAR_VERSIONS = ['0.37.0']
export const VERIFIED_SIDEBAR_RANGE = VERIFIED_SIDEBAR_VERSIONS.join(' || ')
// The browser shares a single Cordis and React. Resolve both peers from the
// consumer even if the checkout happens to sit under a different node_modules.
export const sidebarPeerTypes = {
  '@deepseek-ai/cordis': [resolve('node_modules/@deepseek-ai/cordis/lib/types/index.d.ts')],
  '@deepseek-ai/dsh-client-ui-primitives/client': [resolve('node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/types/client/index.d.ts')],
  react: [resolve('node_modules/@types/react/index.d.ts')],
  'react/jsx-runtime': [resolve('node_modules/@types/react/jsx-runtime.d.ts')],
}
const webClient = {
  platform: 'web',
  inject: ['locale', 'ui-slots', 'ui-conversation', 'ui-sidebar-right', 'modules']
    .map(name => '@deepseek-ai/dsh-client-' + name),
}

function reject(details) {
  console.error('SIDEBAR_CONTRACT_REJECTED ' + JSON.stringify(details))
  process.exit(1)
}

export async function verifiedSidebarPackage() {
  const directory = process.env.SIDEBAR_PACKAGE_DIR
  if (!directory || !isAbsolute(directory) || !existsSync(resolve(directory, 'package.json'))) {
    reject({ message: 'BLOCKED: 请设置 SIDEBAR_PACKAGE_DIR，指向独立安装的 dsh-better-sidebar 包的绝对路径。' })
  }
  const consumer = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'))
  for (const [source, manifest] of [['package.json', consumer], ['package-lock.json', lock.packages['']]]) {
    if (manifest.peerDependencies?.['dsh-better-sidebar'] !== VERIFIED_SIDEBAR_RANGE ||
      manifest.peerDependenciesMeta?.['dsh-better-sidebar']?.optional !== true ||
      ['dependencies', 'devDependencies', 'optionalDependencies'].some(key => 'dsh-better-sidebar' in (manifest[key] ?? {}))) {
      reject({ source, verifiedVersions: VERIFIED_SIDEBAR_VERSIONS,
        message: '声明范围与验证集合不一致：dsh-better-sidebar 必须仅为已验证版本的可选 peer。' })
    }
  }
  const manifest = JSON.parse(await readFile(resolve(directory, 'package.json'), 'utf8'))
  if (manifest.name !== 'dsh-better-sidebar' || !VERIFIED_SIDEBAR_VERSIONS.includes(manifest.version)) {
    reject({ package: manifest.name, installedVersion: manifest.version,
      declaredRange: consumer.peerDependencies['dsh-better-sidebar'], verifiedVersions: VERIFIED_SIDEBAR_VERSIONS,
      message: '该包或版本未被验证，不在声明的兼容范围内；拒绝执行契约检查。' })
  }
  // Check the public subpath before reading declarations. Never follow a provider-supplied redirect.
  const service = manifest.exports?.['./client/service']
  if (manifest.type !== 'module' || manifest.engines?.dsh !== '>=0.4.0-rc.1 <0.5.0' ||
    manifest.peerDependencies?.['@deepseek-ai/dsh-agent'] !== '^0.4.0-rc.1' ||
    manifest.engines?.node !== '^24.22.3 || >=26.13.1' ||
    manifest.peerDependencies?.['@deepseek-ai/cordis'] !== '^4.3.0' ||
    manifest.peerDependencies?.['@deepseek-ai/schemastery'] !== '>=3.21.0 <4' ||
    !isDeepStrictEqual(manifest.dsh, { manifestVersion: 1, bundle: { patch: './cordis.patch.yml' }, client: webClient }) ||
    !isDeepStrictEqual(manifest.exports?.['./client'], { types: './lib/types/client/index.d.ts', default: './lib/client.js' }) ||
    !isDeepStrictEqual(service, { types: './lib/types/client/service.d.ts', default: './lib/client.js' }) ||
    Object.keys(service)[0] !== 'types') {
    reject({ message: '未经验证的 Sidebar manifest、宿主范围、Web 注入或服务导出。' })
  }
  let declarationDirectory = directory
  let declarationBasis = 'published'
  const clientFiles = [service.types, service.default, manifest.exports['./client'].types]
  if (clientFiles.some(file => existsSync(resolve(directory, file)))) {
    for (const file of clientFiles) {
      const info = await stat(resolve(directory, file)).catch(() => undefined)
      if (!info?.isFile() || !info.size) reject({ file, message: 'Sidebar 发布包缺少客户端文件。' })
    }
  } else {
    // Build the real source declaration graph, including its transitive types.
    // A matching service.ts alone cannot prove imported types are unchanged.
    await mkdir(resolve('.scratch'), { recursive: true })
    declarationDirectory = await mkdtemp(resolve('.scratch/sidebar-types-'))
    const sources = [resolve(directory, 'src/client/service.ts')]
    const cssModules = resolve(directory, 'src/client/css-modules.d.ts')
    if (existsSync(cssModules)) sources.push(cssModules)
    const program = ts.createProgram(sources, {
      strict: true, noUncheckedIndexedAccess: true, skipLibCheck: true,
      declaration: true, emitDeclarationOnly: true, noEmitOnError: true,
      allowImportingTsExtensions: true, target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
      jsx: ts.JsxEmit.ReactJSX, rootDir: resolve(directory, 'src'),
      paths: sidebarPeerTypes,
      outDir: resolve(declarationDirectory, 'lib/types'),
    })
    const diagnostics = ts.getPreEmitDiagnostics(program)
    if (diagnostics.length) reject({ message: '上游源码声明编译失败。',
      diagnostics: ts.formatDiagnosticsWithColorAndContext(diagnostics, {
        getCanonicalFileName: value => value, getCurrentDirectory: () => process.cwd(), getNewLine: () => '\n',
      }) })
    const emitted = program.emit()
    if (emitted.emitSkipped || emitted.diagnostics.length) reject({ message: '上游声明生成失败。' })
    declarationBasis = 'compiled-upstream-source'
  }
  return { directory, manifest, declarationDirectory, declarationBasis }
}
