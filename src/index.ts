#!/usr/bin/env node

import "./no-color";
import fs from "fs";
import path from "path";
import prompts from "prompts";
import { execSync } from "child_process";
import { DEMO_APP_NAME, DemoApp, demoAppFor, demoAppPath, downloadDemoApp } from "./demo-app";
import { detectApps, DetectedApp, Platform } from "./detect";
import { createProjectCommand, detectPackageManager, isWorkspaceRoot, PackageManager, runCommand } from "./package-manager";
import {
  chooseDefaultTestDir,
  createConfigContent,
  createNewPackageJson,
  createTestContent,
  createTsconfigContent,
  describeRunnerExclusion,
  detectOtherTestRunners,
  findInstallProblem,
  installCommands,
  isSupportedNodeVersion,
  Language,
  MINIMUM_NODE_VERSION,
  normalizeTestDir,
  patchGitignore,
  planInstall,
  readPackageJson,
  TestRunner,
  UserFacingError,
  validateTestDir,
  withTestScript,
} from "./project";

type AppChoice = "own" | "demo";

type Answers = {
  language: Language;
  platform: Platform;
  app: AppChoice;
  // not asked when the demo app is chosen
  bundleId?: string;
  testDir: string;
};

const CANCELLED_EXIT_CODE = 130;

function exitIfNodeIsUnsupported(): void {
  const version = process.versions.node;
  if (isSupportedNodeVersion(version)) return;
  console.error(`mobilewright requires Node.js ${MINIMUM_NODE_VERSION} or newer (you have ${version}).`);
  console.error("Upgrade Node.js (for example: nvm install 24) and run npm init mobilewright@latest again.");
  process.exit(1);
}

function findDetectedApp(apps: DetectedApp[], platform: Platform): DetectedApp | undefined {
  return apps.find((app) => app.platform === platform);
}

async function askQuestions(targetDir: string, apps: DetectedApp[], defaultTestDir: string): Promise<Answers> {
  const platforms: Platform[] = ["ios", "android"];
  const detectedPlatform = apps[0]?.platform ?? "ios";

  const response = await prompts(
    [
      {
        type: "select",
        name: "language",
        message: "Do you want to use TypeScript or JavaScript?",
        choices: [
          { title: "TypeScript", value: "ts" },
          { title: "JavaScript", value: "js" },
        ],
        initial: 0,
      },
      {
        type: "select",
        name: "platform",
        message: "Which platform do you want to test?",
        choices: [
          { title: "iOS", value: "ios" },
          { title: "Android", value: "android" },
        ],
        initial: platforms.indexOf(detectedPlatform),
      },
      {
        type: "select",
        name: "app",
        message: "Which app do you want to test?",
        choices: [
          { title: "My own app", value: "own" },
          { title: `Don't have an app? Use the ${DEMO_APP_NAME} demo app`, value: "demo" },
        ],
        initial: 0,
      },
      {
        type: (app: AppChoice) => (app === "demo" ? null : "text"),
        name: "bundleId",
        message: (_app: AppChoice, values: prompts.Answers<string>) => {
          const detected = findDetectedApp(apps, values.platform);
          const hint = detected ? `detected from ${detected.source}` : "leave empty to skip";
          return `What is the app bundle ID to test? (${hint})`;
        },
        initial: (_app: AppChoice, values: prompts.Answers<string>) => findDetectedApp(apps, values.platform)?.bundleId ?? "",
        format: (value: string) => value.trim(),
      },
      {
        type: "text",
        name: "testDir",
        message: "Directory name for test files?",
        initial: defaultTestDir,
        format: (value: string) => normalizeTestDir(targetDir, value),
        validate: (value: string) => validateTestDir(targetDir, value),
      },
    ],
    {
      onCancel: () => {
        console.log("\nCancelled. No files were changed.");
        process.exit(CANCELLED_EXIT_CODE);
      },
    }
  );
  return response as Answers;
}

function writeFileIfMissing(filePath: string, content: string): void {
  if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, content);
}

function writeJson(filePath: string, value: unknown): void {
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2) + "\n");
}

// same order as create-playwright: package.json and install first, so a failed
// install leaves no half-scaffolded project behind
function installDependencies(targetDir: string, language: Language, packageManager: PackageManager): void {
  const pkgPath = path.join(targetDir, "package.json");
  const existing = readPackageJson(pkgPath);
  // a blank package.json would make the package manager fail on a parse error
  if (existing === undefined || Object.keys(existing).length === 0) writeJson(pkgPath, createNewPackageJson(targetDir));

  console.log("\nInstalling dependencies...\n");
  const plan = planInstall(existing ?? {}, language, process.versions.node);
  for (const command of installCommands(plan, packageManager, isWorkspaceRoot(targetDir, existing?.workspaces))) {
    console.log(`${command}\n`);
    try {
      execSync(command, { cwd: targetDir, stdio: "inherit" });
    } catch {
      console.error(`\nFailed to install dependencies. No test files were created; fix the error above and run ${createProjectCommand(packageManager)} again.`);
      process.exit(1);
    }
  }
}

function writeProjectFiles(targetDir: string, answers: Answers, demoApp: DemoApp | undefined): void {
  const { language, platform, testDir } = answers;
  const bundleId = demoApp?.bundleId ?? answers.bundleId ?? "";

  fs.writeFileSync(path.join(targetDir, `mobilewright.config.${language}`), createConfigContent({ language, testDir, platform, bundleId, demoApp }));

  const fullTestDir = path.join(targetDir, testDir);
  fs.mkdirSync(fullTestDir, { recursive: true });
  fs.writeFileSync(path.join(fullTestDir, `example.spec.${language}`), createTestContent(language, demoApp));

  if (language === "ts") {
    writeFileIfMissing(path.join(targetDir, "tsconfig.json"), createTsconfigContent(testDir));
  }

  const gitignorePath = path.join(targetDir, ".gitignore");
  const gitignore = patchGitignore(fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, "utf-8") : undefined);
  if (gitignore !== undefined) fs.writeFileSync(gitignorePath, gitignore);

  // re-read: npm rewrote package.json while installing
  const pkgPath = path.join(targetDir, "package.json");
  writeJson(pkgPath, withTestScript(readPackageJson(pkgPath) ?? {}));
}

function printSuccess(runners: TestRunner[], testDir: string, packageManager: PackageManager, demoApp: DemoApp | undefined): void {
  const devices = demoApp?.deviceType === "simulator" ? "a booted simulator" : "a booted simulator/emulator or a connected device";
  console.log(`
Success! Created mobilewright project.

From this directory, you can run:
  ${runCommand(packageManager, "test")}
    Runs your tests. Needs ${devices}.
  ${runCommand(packageManager, "test --list")}
    Lists the tests without running them.
  ${runCommand(packageManager, "doctor")}
    Checks your setup.

Visit https://mobilewright.dev for more information.`);

  if (runners.length > 0) {
    console.log(`
Your project also uses ${runners.join(", ")}. To keep it from picking up the mobile tests in "${testDir}":`);
    for (const runner of runners) {
      console.log(`  ${describeRunnerExclusion(runner, testDir)}`);
    }
  }
}

async function main() {
  exitIfNodeIsUnsupported();

  console.log(
    "Getting started with writing mobile automation and end-to-end tests"
  );

  const targetDir = process.cwd();
  const existingPkg = readPackageJson(path.join(targetDir, "package.json")) ?? {};
  const runners = detectOtherTestRunners(targetDir, existingPkg);
  const packageManager = detectPackageManager(targetDir, existingPkg.packageManager);
  const answers = await askQuestions(targetDir, detectApps(targetDir), chooseDefaultTestDir(targetDir, runners));

  const validation = validateTestDir(targetDir, answers.testDir);
  if (validation !== true) throw new UserFacingError(validation);

  installDependencies(targetDir, answers.language, packageManager);
  const demoApp = answers.app === "demo" ? demoAppFor(answers.platform) : undefined;
  writeProjectFiles(targetDir, answers, demoApp);
  if (demoApp) console.log(`\nDownloading the ${DEMO_APP_NAME} demo app to ${demoAppPath(demoApp)}...`);
  const downloadProblem = demoApp ? await downloadDemoApp(targetDir, demoApp) : undefined;

  const problem = findInstallProblem(targetDir);
  if (problem) {
    console.error(`\n${problem}`);
    process.exit(1);
  }

  printSuccess(runners, answers.testDir, packageManager, demoApp);
  // last, so that the success text does not push it out of sight
  if (downloadProblem) console.error(`\n${downloadProblem}`);
}

main().catch((error) => {
  if (error instanceof UserFacingError) {
    console.error(`Error: ${error.message}`);
  } else {
    console.error(error);
  }
  process.exit(1);
});
