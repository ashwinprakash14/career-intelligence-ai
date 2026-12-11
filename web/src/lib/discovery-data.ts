import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import {
  discoveryRunStatePath,
  readDiscoveryRunState,
  summarizeDiscoveryRunState,
} from "@/lib/discovery-run-state.mjs";

const DIGEST_FILE_RE = /^daily-digest-\d{4}-\d{2}-\d{2}\.md$/;
const DISCOVERY_FILE_RE = /^india-discovery-\d{4}-\d{2}-\d{2}\.json$/;
const FUNDED_FILE_RE = /^funded-companies-\d{4}-\d{2}-\d{2}\.json$/;

function readJsonSafe(filePath: string) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf-8"));
  } catch {
    return null;
  }
}

export function readDiscoveryDashboardData(requestedDigest?: string) {
  const root = careerOpsRoot();
  const outputDir = path.join(root, "output");
  const reportsDir = path.join(root, "reports");

  let discovery = readJsonSafe(path.join(outputDir, "india-discovery-latest.json"));
  if (!discovery && fs.existsSync(outputDir)) {
    const dated = fs
      .readdirSync(outputDir)
      .filter((f) => DISCOVERY_FILE_RE.test(f))
      .sort()
      .reverse();
    if (dated[0]) discovery = readJsonSafe(path.join(outputDir, dated[0]));
  }

  let funded = null;
  if (fs.existsSync(outputDir)) {
    const fundedFiles = fs
      .readdirSync(outputDir)
      .filter((f) => FUNDED_FILE_RE.test(f))
      .sort()
      .reverse();
    if (fundedFiles[0]) funded = readJsonSafe(path.join(outputDir, fundedFiles[0]));
  }

  const digests = fs.existsSync(reportsDir)
    ? fs
        .readdirSync(reportsDir)
        .filter((f) => DIGEST_FILE_RE.test(f))
        .sort()
        .reverse()
    : [];

  const activeDigestName =
    requestedDigest && DIGEST_FILE_RE.test(requestedDigest) && digests.includes(requestedDigest)
      ? requestedDigest
      : digests[0] ?? null;

  let activeDigestContent = "";
  if (activeDigestName) {
    try {
      activeDigestContent = fs.readFileSync(path.join(reportsDir, activeDigestName), "utf-8");
    } catch {
      activeDigestContent = "";
    }
  }

  let runState;
  try {
    runState = summarizeDiscoveryRunState(readDiscoveryRunState(discoveryRunStatePath(root)));
  } catch {
    runState = summarizeDiscoveryRunState(null);
  }

  return {
    discovery,
    funded,
    digests,
    activeDigestName,
    activeDigestContent,
    runState,
  };
}
