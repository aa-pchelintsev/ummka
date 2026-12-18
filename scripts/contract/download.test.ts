import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const bytes = "not a Gradle distribution";

for (const tool of ["curl", "gradle"]) {
  test(`${tool} retries a refused connection and verifies the response`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "ummka-download-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    let hits = 0;
    const server = createServer((_req, res) => {
      hits++;
      res.end(bytes);
    });
    t.after(() => {
      server.close();
    });
    const host = "127.0.0.1";
    server.listen(0, host);
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const { port } = address;
    server.close();
    await once(server, "close");

    const url = `http://${host}:${port}/gradle-test-bin.zip`;
    const target = join(dir, "download");
    let command: string;
    let args: string[];
    if (tool === "curl") {
      // Verbose output exposes intermediate failures even with --silent.
      writeFileSync(join(dir, ".curlrc"), "verbose\n");
      command = "sh";
      args = [
        "scripts/contract/download-verified.sh",
        target,
        url,
        createHash("sha256").update(bytes).digest("hex"),
      ];
    } else {
      const prefix = "src-tauri/gen/android/gradle/wrapper/gradle-wrapper";
      const jar = join(dir, "gradle-wrapper.jar");
      copyFileSync(`${prefix}.jar`, jar);
      const properties = readFileSync(`${prefix}.properties`, "utf8");
      writeFileSync(
        join(dir, "gradle-wrapper.properties"),
        properties.replace(/^distributionUrl=.*$/m, `distributionUrl=${url}`),
      );
      assert.ok(process.env.JAVA_HOME);
      command = join(process.env.JAVA_HOME, "bin", "java");
      args = ["-jar", jar, "--version"];
    }

    // Wait for the first connection failure, independent of JVM startup time.
    let log = "";
    let refused = false;
    const error = await new Promise<Error | null>((resolve) => {
      const child = execFile(
        command,
        args,
        {
          timeout: 20_000,
          env: {
            ...process.env,
            CURL_HOME: dir,
            GRADLE_USER_HOME: dir,
            NO_PROXY: host,
            no_proxy: host,
            LC_ALL: "C",
          },
        },
        (err) => resolve(err),
      );
      function observe(chunk: Buffer) {
        log += chunk.toString();
        if (!refused && /connection refused|failed to connect/i.test(log)) {
          refused = true;
          server.listen(port, host);
        }
      }
      child.stdout?.on("data", observe);
      child.stderr?.on("data", observe);
    });
    assert.ok(refused, log);
    assert.equal(hits, 1, log);
    if (tool === "curl") {
      assert.ifError(error);
      assert.equal(readFileSync(target, "utf8"), bytes);
    } else {
      assert.ok(error);
      assert.match(log, /Verification of Gradle distribution failed/);
    }
  });
}
