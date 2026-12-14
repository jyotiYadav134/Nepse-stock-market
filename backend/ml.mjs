import { spawn } from 'node:child_process';

export function runMl(
  { pythonBin, scriptPath, rootDir },
  request,
  timeoutMs = 120000
) {
  return new Promise((resolve, reject) => {
    console.log('\n[ML] Starting Python prediction...');
    console.log('[ML] Python:', pythonBin);
    console.log('[ML] Script:', scriptPath);
    console.log('[ML] Working directory:', rootDir);

    const child = spawn(pythonBin, ['-u', scriptPath], {
      cwd: rootDir,
      env: {
        ...process.env,
        PYTHONUNBUFFERED: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let output = '';
    let errors = '';
    let settled = false;

    const finish = (callback) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback();
    };

    const timer = setTimeout(() => {
      finish(() => {
        console.error('\n[ML] Prediction timeout.');
        console.error('[ML] STDERR so far:\n', errors || '(empty)');
        console.error('[ML] STDOUT so far:\n', output || '(empty)');

        try {
          child.kill();
        } catch {
          // Ignore kill error
        }

        reject(
          new Error(
            `Prediction timed out after ${timeoutMs / 1000} seconds.\n` +
              (errors
                ? `Python error/output:\n${errors}`
                : 'Python produced no stderr. The model may be hanging while importing or loading.')
          )
        );
      });
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      output += text;

      console.log('[ML stdout]', text.trim());

      if (output.length > 5_000_000) {
        finish(() => {
          try {
            child.kill();
          } catch {
            // Ignore
          }

          reject(
            new Error(
              'Prediction output exceeded the 5 MB safety limit.'
            )
          );
        });
      }
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      errors += text;

      // Important for debugging Python problems
      console.error('[ML stderr]', text.trim());
    });

    child.on('error', (error) => {
      finish(() => {
        reject(
          new Error(
            `Could not start Python process: ${error.message}\n` +
              `Python executable: ${pythonBin}\n` +
              `Script: ${scriptPath}`
          )
        );
      });
    });

    child.on('close', (code, signal) => {
      finish(() => {
        console.log(`[ML] Python exited with code ${code}, signal ${signal}`);

        if (code !== 0) {
          reject(
            new Error(
              errors.trim() ||
                output.trim() ||
                `Prediction process exited with code ${code}.`
            )
          );
          return;
        }

        if (!output.trim()) {
          reject(
            new Error(
              errors.trim() ||
                'Python prediction script completed but returned no output.'
            )
          );
          return;
        }

        try {
          /*
           * The Python program should print ONLY the final JSON to stdout.
           *
           * If Python also prints diagnostic messages to stdout,
           * try parsing the final non-empty line.
           */
          let jsonText = output.trim();

          try {
            const data = JSON.parse(jsonText);

            if (data?.error) {
              reject(new Error(String(data.error)));
              return;
            }

            resolve(data);
            return;
          } catch {
            // Try last line in case Python printed logs first
            const lines = jsonText
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean);

            jsonText = lines.at(-1);

            const data = JSON.parse(jsonText);

            if (data?.error) {
              reject(new Error(String(data.error)));
              return;
            }

            resolve(data);
          }
        } catch (error) {
          console.error('[ML] Invalid Python output:\n', output);

          reject(
            new Error(
              `Prediction service returned invalid JSON.\n\n` +
                `STDOUT:\n${output}\n\n` +
                `STDERR:\n${errors}\n\n` +
                `Parser error: ${error.message}`
            )
          );
        }
      });
    });

    try {
      child.stdin.write(JSON.stringify(request));
      child.stdin.end();
    } catch (error) {
      finish(() => {
        reject(
          new Error(
            `Failed to send prediction request to Python: ${error.message}`
          )
        );
      });
    }
  });
}