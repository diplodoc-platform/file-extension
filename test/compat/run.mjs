import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {
    copyFileSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from '@diplodoc/infra/esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const evidenceRoot = resolve(process.env.FILE_PACKAGE_EVIDENCE_DIR || tmpdir());
mkdirSync(evidenceRoot, {recursive: true});
const evidence = mkdtempSync(join(evidenceRoot, 'file-package-'));
const tmp = mkdtempSync(join(tmpdir(), 'file-fixture-'));
const npm = process.env.npm_execpath;
if (!npm) throw new Error('Run with npm run test:package');
const directivePath = 'node_modules/@diplodoc/directive';
const sourceLock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
const expectedDirective = sourceLock.packages[directivePath];
const report = {node: process.version, evidence, fixtures: [], result: 'failed'};

function run(command, args, cwd, label, allowFailure = false) {
    const result = spawnSync(command, args, {cwd, encoding: 'utf8'});
    writeFileSync(join(evidence, `${label}.stdout.log`), result.stdout || '');
    writeFileSync(join(evidence, `${label}.stderr.log`), result.stderr || '');
    if (result.error || (!allowFailure && result.status !== 0)) {
        throw result.error || new Error(`${label} failed: ${result.status}`);
    }
    return result;
}
function files(dir, base = dir) {
    return readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
        const path = join(dir, entry.name);
        return entry.isDirectory() ? files(path, base) : [relative(base, path)];
    });
}
const hash = (bytes) => createHash('sha512').update(bytes).digest('base64');

try {
    run(process.execPath, [npm, 'run', 'build'], root, 'build');
    const pack = JSON.parse(
        run(process.execPath, [npm, 'pack', '--json', '--pack-destination', evidence], root, 'pack')
            .stdout,
    )[0];
    const archive = join(evidence, pack.filename);
    if (pack.integrity !== `sha512-${hash(readFileSync(archive))}`)
        throw new Error('Archive integrity mismatch');
    const version = '15.0.3';
    const dir = join(tmp, version);
    mkdirSync(dir);
    copyFileSync(archive, join(dir, pack.filename));
    for (const name of ['native.mts', 'native.cts', 'reexport.cts', 'reexport.mts', 'runtime.cjs'])
        copyFileSync(join(root, 'test/compat', `${name}.template`), join(dir, name));
    const dependencies = {
        '@diplodoc/file-extension': `file:./${pack.filename}`,
        '@types/node': '24.10.0',
        'markdown-it': version,
        typescript: '6.0.3',
    };
    const manifest = {private: true, type: 'module', dependencies};
    writeFileSync(join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    run(process.execPath, [npm, 'install', '--strict-peer-deps'], dir, `${version}-install`);
    run(process.execPath, [npm, 'ci', '--strict-peer-deps'], dir, `${version}-ci`);
    const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8'));
    const resolvedParsers = Object.keys(lock.packages).filter((path) =>
        path.endsWith('/markdown-it'),
    );
    if (
        resolvedParsers.length !== 1 ||
        lock.packages['node_modules/markdown-it']?.version !== version
    )
        throw new Error('Expected one shared Markdown-it 15 host');
    if (lock.packages['node_modules/@diplodoc/file-extension'].integrity !== pack.integrity)
        throw new Error('Lock integrity mismatch');
    const directive = lock.packages[directivePath];
    if (
        directive?.version !== expectedDirective.version ||
        directive.integrity !== expectedDirective.integrity
    )
        throw new Error('Installed Directive differs from the source lockfile');
    const extracted = join(dir, 'extracted');
    mkdirSync(extracted);
    run('tar', ['-xzf', archive, '-C', extracted], dir, `${version}-extract`);
    const packed = join(extracted, 'package'),
        installed = join(dir, 'node_modules/@diplodoc/file-extension');
    const a = files(packed).sort(),
        b = files(installed).sort();
    if (
        JSON.stringify(a) !== JSON.stringify(b) ||
        a.some(
            (name) =>
                hash(readFileSync(join(packed, name))) !==
                hash(readFileSync(join(installed, name))),
        )
    )
        throw new Error('Installed bytes mismatch');
    const resolveFromHost = createRequire(join(dir, 'package.json')).resolve;
    const styles = '@diplodoc/file-extension/runtime/styles';
    assert.equal(resolveFromHost(styles), resolveFromHost(`${styles}.css`));
    assert.deepEqual(
        readFileSync(resolveFromHost(`${styles}.scss`)),
        readFileSync(join(root, 'src/runtime/styles/file.scss')),
    );
    assert.match(
        readFileSync(resolveFromHost(styles), 'utf8'),
        /var\(--yfm-file-icon-color,\s*var\(--yfm-color-file-icon,\s*var\(--yfm-color-text,/,
    );

    const config = {
        compilerOptions: {
            target: 'ES2022',
            module: 'NodeNext',
            moduleResolution: 'NodeNext',
            strict: true,
            skipLibCheck: false,
            noEmit: true,
            types: ['node'],
        },
        include: [
            'native.mts',
            'native.cts',
            'reexport.cts',
            'reexport.mts',
            'node_modules/@diplodoc/file-extension/build/**/*.d.ts',
        ],
    };
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify(config, null, 2));
    const tsc = join(dir, 'node_modules/typescript/bin/tsc');
    run(process.execPath, [tsc, '-p', 'tsconfig.json'], dir, `${version}-all-dts`);
    run(
        process.execPath,
        [
            tsc,
            '--ignoreConfig',
            '--strict',
            '--skipLibCheck',
            'false',
            '--module',
            'NodeNext',
            '--moduleResolution',
            'NodeNext',
            '--target',
            'ES2022',
            '--declaration',
            '--emitDeclarationOnly',
            '--outDir',
            'declarations',
            'reexport.cts',
            'reexport.mts',
        ],
        dir,
        `${version}-reexport`,
    );
    for (const ext of ['cts', 'mts']) {
        const reexport = readFileSync(join(dir, `declarations/reexport.d.${ext}`), 'utf8');
        if (!reexport.includes('@diplodoc/file-extension') || reexport.includes('/build/'))
            throw new Error('Nonportable reexport');
        copyFileSync(
            join(dir, `declarations/reexport.d.${ext}`),
            join(evidence, `${version}-reexport.d.${ext}`),
        );
    }
    const browser = await build({
        stdin: {
            contents: `export {default as MarkdownIt} from 'markdown-it';
export {transform} from '@diplodoc/file-extension';`,
            resolveDir: dir,
        },
        bundle: true,
        platform: 'browser',
        format: 'esm',
        metafile: true,
        write: false,
    });
    const parserEntries = Object.values(browser.metafile.inputs).flatMap(({imports}) =>
        imports.filter(({original}) => original === 'markdown-it').map(({path}) => path),
    );
    const uniqueEntries = [...new Set(parserEntries)];
    assert.equal(
        uniqueEntries.length,
        1,
        `Expected one browser entry for markdown-it, got ${JSON.stringify(uniqueEntries)}`,
    );
    run(process.execPath, ['runtime.cjs'], dir, `${version}-runtime`);
    run(
        process.execPath,
        [
            '--input-type=module',
            '-e',
            "import * as runtime from '@diplodoc/file-extension/runtime'; if (Object.keys(runtime.default).length || Object.keys(runtime).some((key) => key !== 'default' && key !== 'module.exports')) throw Error('unexpected CJS runtime namespace');",
        ],
        dir,
        `${version}-runtime-esm`,
    );
    copyFileSync(join(dir, 'package.json'), join(evidence, `${version}-package.json`));
    copyFileSync(join(dir, 'package-lock.json'), join(evidence, `${version}-package-lock.json`));
    report.fixtures.push({version, files: a.length, allDts: true, runtime: true});
    report.integrity = pack.integrity;
    report.archive = pack.filename;
    report.sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex');
    report.result = 'passed';
} finally {
    writeFileSync(join(evidence, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
    rmSync(tmp, {recursive: true, force: true});
    process.stdout.write(`Package evidence: ${evidence}\n`);
}
