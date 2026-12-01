const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const version = '8.1.4';
const source = `ffmpeg-${version}`;
const archive = `${source}.tar.xz`;
const sourceUrl = `https://ffmpeg.org/releases/${archive}`;
const checksum = '8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac';
const root = path.join(__dirname, '..', '.hearth-build', 'ffmpeg');

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.status ?? result.signal}).`);
}

function configureArgs(platform, arch) {
  if (platform !== process.platform || !['darwin', 'win32', 'linux'].includes(platform) ||
      !['x64', 'arm64'].includes(arch) || (platform === 'win32' && arch !== 'x64') ||
      (platform !== 'darwin' && arch !== process.arch)) {
    throw new Error(`Build FFmpeg for ${platform}/${arch} on a matching host. macOS supports both x64 and arm64 from either Mac.`);
  }
  const args = [
    '--disable-gpl', '--disable-nonfree', '--disable-version3', '--disable-autodetect',
    '--disable-doc', '--disable-debug', '--disable-ffplay', '--disable-ffprobe', '--disable-shared', '--enable-static',
  ];
  if (arch === 'x64' && spawnSync('nasm', ['-v']).status !== 0) args.push('--disable-x86asm');
  if (platform === 'darwin') {
    const cpu = arch === 'x64' ? 'x86_64' : 'arm64';
    const flags = `-arch ${cpu} -mmacosx-version-min=12.0`;
    args.push(`--arch=${cpu}`, '--cc=clang', `--extra-cflags=${flags}`, `--extra-ldflags=${flags}`, '--enable-securetransport');
    if (arch !== process.arch) args.push('--enable-cross-compile');
  } else if (platform === 'win32') {
    args.push('--target-os=mingw32', '--arch=x86_64', '--cc=gcc', '--extra-ldflags=-static', '--enable-schannel');
  }
  return args;
}

async function build(platform, arch) {
  const args = configureArgs(platform, arch);
  const script = await fs.readFile(__filename);
  const fingerprint = createHash('sha256').update(script).update(JSON.stringify(args)).digest('hex');
  const target = path.join(root, `${platform}-${arch}`);
  const binary = platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const stamp = `${fingerprint}\n`;
  const cached = await fs.readFile(path.join(target, 'build.sha256'), 'utf8').catch(() => '');
  if (cached === stamp && await fs.stat(path.join(target, binary)).catch(() => null) &&
      await fs.stat(path.join(target, archive)).catch(() => null)) return;

  await fs.mkdir(root, { recursive: true });
  const temporary = await fs.mkdtemp(path.join(root, '.build-'));
  try {
    const bundle = path.join(temporary, 'bundle');
    await fs.mkdir(bundle);
    const download = await fetch(sourceUrl, { signal: AbortSignal.timeout(120000) });
    if (!download.ok) throw new Error(`FFmpeg source download returned HTTP ${download.status}.`);
    const bytes = Buffer.from(await download.arrayBuffer());
    if (createHash('sha256').update(bytes).digest('hex') !== checksum) throw new Error('FFmpeg source checksum mismatch.');
    await fs.writeFile(path.join(temporary, archive), bytes);
    run('tar', ['-xf', archive], temporary);

    const tree = path.join(temporary, source);
    run('sh', ['configure', ...args], tree);
    run('make', [`-j${Math.min(os.availableParallelism(), 8)}`, binary], tree);
    await fs.copyFile(path.join(tree, binary), path.join(bundle, binary));
    await fs.chmod(path.join(bundle, binary), 0o755);
    await fs.rename(path.join(temporary, archive), path.join(bundle, archive));
    for (const name of ['COPYING.LGPLv2.1', 'LICENSE.md']) await fs.copyFile(path.join(tree, name), path.join(bundle, name));
    await fs.writeFile(path.join(bundle, 'build-ffmpeg.cjs'), script);
    await fs.writeFile(path.join(bundle, 'BUILD.txt'), [
      `FFmpeg ${version} is included under the GNU LGPL version 2.1 or later.`,
      'This directory contains the corresponding unmodified source archive and build script.',
      `Source: ${sourceUrl}`, `Source SHA-256: ${checksum}`, `Target: ${platform}/${arch}`,
      `Configure arguments: ${JSON.stringify(args)}`, '',
    ].join('\n'));
    await fs.writeFile(path.join(bundle, 'build.sha256'), stamp);
    await fs.rm(target, { recursive: true, force: true });
    await fs.rename(bundle, target);
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
}

module.exports = async function beforePack(context) {
  const { Arch } = require('electron-builder');
  await build(context.electronPlatformName, Arch[context.arch]);
};

if (require.main === module) {
  build(process.platform, process.argv[2] || process.arch).catch((error) => {
    console.error(`Could not build FFmpeg: ${error.message}`);
    process.exitCode = 1;
  });
}
