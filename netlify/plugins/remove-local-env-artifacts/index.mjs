import { lstatSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const generatedEnvFile = join('.netlify', 'functions-internal', '___netlify-server-handler', '.env.local');

export function removeLocalEnvArtifact(root = process.cwd()) {
  const target = join(root, generatedEnvFile);
  try {
    if (!lstatSync(target).isFile()) return false;
  } catch {
    return false;
  }
  rmSync(target);
  return true;
}

export default {
  onPostBuild() {
    if (removeLocalEnvArtifact()) {
      console.info('[netlify-secrets-cleanup] removed a developer-local env file from the generated Next.js handler artifact');
    }
  },
};
