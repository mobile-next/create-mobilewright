import fs from "fs";
import path from "path";
import type { Platform } from "./detect";

export type DemoApp = {
  bundleId: string;
  fileName: string;
  url: string;
  // the iOS build is a simulator build, so the config must not pick a real iPhone
  deviceType?: "simulator";
};

export const DEMO_APP_NAME = "Milliways";
const DEMO_APP_DIR = "apps";
const DEMO_APP_BUNDLE_ID = "com.mobilenext.Milliways";
const DEMO_APP_RELEASE_URL = "https://github.com/mobile-next/Milliways/releases/latest/download";
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;

export function demoAppFor(platform: Platform): DemoApp {
  const fileName = platform === "ios" ? "Milliways-simulator.zip" : "Milliways.apk";
  return {
    bundleId: DEMO_APP_BUNDLE_ID,
    fileName,
    url: `${DEMO_APP_RELEASE_URL}/${fileName}`,
    ...(platform === "ios" ? { deviceType: "simulator" as const } : {}),
  };
}

export function demoAppPath(app: DemoApp): string {
  return `${DEMO_APP_DIR}/${app.fileName}`;
}

export async function downloadFile(url: string, destination: string): Promise<void> {
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url} answered ${response.status} ${response.statusText}`);
  const content = Buffer.from(await response.arrayBuffer());
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, content);
}

// node's fetch reports "fetch failed" and keeps the reason (e.g. ENOTFOUND) in the cause
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = (error as { cause?: unknown }).cause;
  return cause instanceof Error ? `${error.message}: ${cause.message}` : error.message;
}

// the project is complete without the file, so a failed download is not fatal:
// the returned text tells the user how to get the file
export async function downloadDemoApp(targetDir: string, app: DemoApp): Promise<string | undefined> {
  const relativePath = demoAppPath(app);
  try {
    await downloadFile(app.url, path.join(targetDir, relativePath));
    return undefined;
  } catch (error) {
    return [
      `Could not download the ${DEMO_APP_NAME} demo app (${describeError(error)}).`,
      `Download ${app.url} and save it as ${relativePath} before you run the tests.`,
    ].join("\n");
  }
}
