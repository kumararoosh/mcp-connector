import * as fs from "fs";
import * as path from "path";
import simpleGit, { SimpleGit } from "simple-git";

/**
 * Manages the git repository where generated connectors are committed.
 * Each new connector version is a new commit, giving full audit history.
 */
export class GitManager {
  private git: SimpleGit;

  constructor(private repoPath: string) {
    fs.mkdirSync(repoPath, { recursive: true });
    this.git = simpleGit(repoPath);
  }

  async init(): Promise<void> {
    const isRepo = await this.git
      .checkIsRepo()
      .catch(() => false);

    if (!isRepo) {
      await this.git.init();
      await this.git.addConfig("user.name", "mcp-connector");
      await this.git.addConfig("user.email", "mcp-connector@local");
    }
  }

  /**
   * Writes the generated connector source to disk and commits it.
   * Returns the path to the written file.
   */
  async commitConnector(
    connectorSource: string,
    sourceServerName: string,
    targetServerName: string
  ): Promise<string> {
    await this.init();

    const slug = `${sanitize(sourceServerName)}-to-${sanitize(targetServerName)}`;
    const filename = `${slug}.connector.ts`;
    const filePath = path.join(this.repoPath, filename);

    fs.writeFileSync(filePath, connectorSource, "utf-8");

    await this.git.add(filename);
    await this.git.commit(
      `chore: regenerate connector ${slug}\n\n` +
        `Generated: ${new Date().toISOString()}\n` +
        `Source: ${sourceServerName}\n` +
        `Target: ${targetServerName}`
    );

    const hash = await this.git.revparse(["HEAD"]);
    console.log(
      `[mcp-connector] Committed generated connector ${filename} @ ${hash.trim()}`
    );

    return filePath;
  }

  async log(): Promise<string> {
    await this.init();
    const log = await this.git.log();
    return log.all
      .map((c) => `${c.hash.slice(0, 7)} ${c.date} ${c.message}`)
      .join("\n");
  }
}

function sanitize(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
}
