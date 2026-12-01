// An owned external Chromium process supplies a deliberate PDF response for this
// journey. DOM layout, JobCtrl's renderer, extraction and publication stay real.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { Socket } from "node:net";

const [, , pdfPath, executable, ...args] = process.argv;
const data = readFileSync(pdfPath).toString("base64");
const browser = spawn(executable, args, { stdio: ["ignore", "inherit", "inherit", "pipe", "pipe"] });
const fromDriver = new Socket({ fd: 3, readable: true, writable: false });
const toDriver = new Socket({ fd: 4, readable: false, writable: true });
browser.stdio[4].pipe(toDriver, { end: false });
const handle = "owned-synthetic-print-output";
let pending = Buffer.alloc(0);
fromDriver.on("data", (chunk) => {
  pending = Buffer.concat([pending, chunk]);
  let end;
  while ((end = pending.indexOf(0)) >= 0) {
    const frame = pending.subarray(0, end + 1);
    pending = pending.subarray(end + 1);
    const request = JSON.parse(frame.subarray(0, end));
    let result;
    if (request.method === "Page.printToPDF") result = { stream: handle };
    else if (request.params?.handle === handle && request.method === "IO.read")
      result = { data, base64Encoded: true, eof: true };
    else if (request.params?.handle === handle && request.method === "IO.close") result = {};
    if (result) {
      toDriver.write(JSON.stringify({ id: request.id, sessionId: request.sessionId, result }) + "\0");
    } else {
      browser.stdio[3].write(frame);
    }
  }
});
fromDriver.on("end", () => browser.stdio[3].end());
browser.on("close", (status) => {
  fromDriver.destroy();
  toDriver.end();
  process.exitCode = status ?? 1;
});
