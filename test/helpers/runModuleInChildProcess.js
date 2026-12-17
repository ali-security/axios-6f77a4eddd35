import { execFile } from 'child_process';

export function runModuleInChildProcess(source, options) {
  return new Promise(function (resolve, reject) {
    execFile(
      process.execPath,
      // Older Node.js lines report the ES module loader as experimental on stderr.
      ['--no-warnings', '--input-type=module', '-e', source],
      Object.assign({ timeout: 3000, killSignal: 'SIGKILL' }, options),
      function (error, stdout, stderr) {
        if (error) {
          error.stdout = stdout;
          error.stderr = stderr;
          return reject(error);
        }
        resolve(stdout);
      }
    );
  });
}
