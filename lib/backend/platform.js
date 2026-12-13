// Release asset names use Go OS/architecture names, not Node's win32/x64.
function platform(os = process.platform, arch = process.arch) {
  if (!['darwin', 'linux', 'win32'].includes(os) || !['arm64', 'x64'].includes(arch) || os === 'win32' && arch !== 'x64') {
    throw new Error('Backend supports macOS/Linux x64 or arm64 and Windows x64. On Windows ARM, use x64 Node under emulation or WSL2.');
  }
  return `${os === 'win32' ? 'windows' : os}_${arch === 'x64' ? 'amd64' : 'arm64'}`;
}
function executable(name, os = process.platform) { return name + (os === 'win32' ? '.exe' : ''); }
function executables(os = process.platform) { return ['cyan-server', 'cyan-setup'].map(name => executable(name, os)); }
function assetName(name, target) { return target.startsWith('windows_') ? `${name.replace(/\.exe$/, '')}_${target}.exe` : `${name}_${target}`; }
module.exports = { platform, executable, executables, assetName };
