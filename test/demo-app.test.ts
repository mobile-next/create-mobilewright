import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import http from "http";
import type { AddressInfo } from "net";
import path from "path";
import { DemoApp, demoAppFor, demoAppPath, downloadDemoApp, downloadFile } from "../src/demo-app";
import { createConfigContent, createTestContent } from "../src/project";
import { createTempDir } from "./helpers";

type FakeResponse = {
  status: number;
  body: string;
  // answered on /app.zip, after a redirect from /latest/app.zip
  redirectFirst?: boolean;
};

async function withServerAnswering(response: FakeResponse, run: (url: string) => Promise<void>): Promise<void> {
  const server = http.createServer((request, reply) => {
    if (response.redirectFirst && request.url === "/latest/app.zip") {
      reply.writeHead(302, { location: "/app.zip" });
      reply.end();
      return;
    }
    reply.writeHead(response.status);
    reply.end(response.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}${response.redirectFirst ? "/latest" : ""}/app.zip`);
  } finally {
    server.close();
  }
}

function demoConfigFor(platform: "ios" | "android"): string {
  const demoApp = demoAppFor(platform);
  return createConfigContent({ language: "ts", testDir: "tests", platform, bundleId: demoApp.bundleId, demoApp });
}

test("demo app: iOS gets the simulator build from the latest Milliways release", () => {
  const demoApp = demoAppFor("ios");
  assert.equal(demoApp.url, "https://github.com/mobile-next/Milliways/releases/latest/download/Milliways-simulator.zip");
  assert.equal(demoAppPath(demoApp), "apps/Milliways-simulator.zip");
});

test("demo app: Android gets the APK from the latest Milliways release", () => {
  const demoApp = demoAppFor("android");
  assert.equal(demoApp.url, "https://github.com/mobile-next/Milliways/releases/latest/download/Milliways.apk");
  assert.equal(demoAppPath(demoApp), "apps/Milliways.apk");
});

test("demo app config: iOS installs the downloaded build on a simulator only", () => {
  const config = demoConfigFor("ios");
  assert.match(config, /bundleId: "com\.mobilenext\.Milliways",/);
  assert.match(config, /deviceType: "simulator",/);
  assert.match(config, /installApps: "\.\/apps\/Milliways-simulator\.zip",/);
});

test("demo app config: Android installs the APK on any device", () => {
  const config = demoConfigFor("android");
  assert.match(config, /bundleId: "com\.mobilenext\.Milliways",/);
  assert.match(config, /installApps: "\.\/apps\/Milliways\.apk",/);
  assert.doesNotMatch(config, /deviceType/);
});

test("demo app config: nothing is installed for the user's own app", () => {
  const config = createConfigContent({ language: "ts", testDir: "tests", platform: "ios", bundleId: "com.acme.app" });
  assert.doesNotMatch(config, /installApps|deviceType/);
});

test("demo app test: asserts on the text of the Milliways home screen", () => {
  for (const language of ["ts", "js"] as const) {
    assert.match(createTestContent(language, demoAppFor("ios")), /getByText\('Welcome to Milliways'\)/);
  }
  assert.doesNotMatch(createTestContent("ts"), /Milliways/);
});

test("download: saves the file and creates its directory", async () => {
  const destination = path.join(createTempDir(), "apps", "app.zip");
  await withServerAnswering({ status: 200, body: "app bytes" }, (url) => downloadFile(url, destination));
  assert.equal(fs.readFileSync(destination, "utf-8"), "app bytes");
});

test("download: an HTTP error is reported and no file is written", async () => {
  const destination = path.join(createTempDir(), "apps", "app.zip");
  await withServerAnswering({ status: 404, body: "Not Found" }, async (url) => {
    await assert.rejects(downloadFile(url, destination), /answered 404/);
  });
  assert.equal(fs.existsSync(destination), false);
});

test("download: follows the redirect that a GitHub release URL answers with", async () => {
  const destination = path.join(createTempDir(), "apps", "app.zip");
  await withServerAnswering({ status: 200, body: "app bytes", redirectFirst: true }, (url) => downloadFile(url, destination));
  assert.equal(fs.readFileSync(destination, "utf-8"), "app bytes");
});

test("demo app download: a failure does not throw, and says where to get the file and where to save it", async () => {
  const projectDir = createTempDir();
  await withServerAnswering({ status: 404, body: "Not Found" }, async (url) => {
    const demoApp: DemoApp = { ...demoAppFor("android"), url };
    const problem = await downloadDemoApp(projectDir, demoApp);
    assert.match(problem ?? "", /answered 404/);
    assert.ok(problem?.includes(`Download ${url} and save it as apps/Milliways.apk`));
  });
});

test("demo app download: success saves the file under apps/ and reports no problem", async () => {
  const projectDir = createTempDir();
  await withServerAnswering({ status: 200, body: "apk bytes" }, async (url) => {
    assert.equal(await downloadDemoApp(projectDir, { ...demoAppFor("android"), url }), undefined);
  });
  assert.equal(fs.readFileSync(path.join(projectDir, "apps", "Milliways.apk"), "utf-8"), "apk bytes");
});
