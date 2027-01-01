#!/usr/bin/env node

import {copyFile} from 'node:fs/promises';
import {build, sassPlugin} from '@diplodoc/infra/esbuild';

import tsConfig from '../tsconfig.json' with {type: 'json'};

const outDir = 'build';

/** @type {import('esbuild').BuildOptions} */
const common = {
    bundle: true,
    sourcemap: true,
    target: tsConfig.compilerOptions.target,
    tsconfig: './tsconfig.publish.json',
};

/** @type {import('esbuild').BuildOptions}*/
const plugin = {
    ...common,
    entryPoints: ['src/plugin/index.ts'],
    outfile: outDir + '/plugin/index.js',
    platform: 'browser',
    format: 'esm',
    packages: 'external',
};

/** @type {import('esbuild').BuildOptions}*/
const pluginNode = {
    ...common,
    entryPoints: ['src/plugin/index-node.ts'],
    outfile: outDir + '/plugin/index-node.js',
    platform: 'node',
    packages: 'external',
};

/** @type {import('esbuild').BuildOptions}*/
const runtime = {
    ...common,
    entryPoints: ['src/runtime/index.ts'],
    outfile: outDir + '/runtime/index.js',
    minify: true,
    platform: 'browser',
    plugins: [sassPlugin()],
};

await Promise.all([build(plugin), build(pluginNode), build(runtime)]);
await copyFile('src/runtime/styles/file.scss', `${outDir}/runtime/styles.scss`);
