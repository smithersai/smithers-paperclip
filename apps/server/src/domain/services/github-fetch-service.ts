function isGitHubDotCom(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return normalized === "github.com" || normalized === "www.github.com";
}

export function gitHubApiBase(hostname: string): string {
  return isGitHubDotCom(hostname) ? "https://api.github.com" : `https://${hostname}/api/v3`;
}

export function resolveRawGitHubUrl(
  hostname: string,
  owner: string,
  repo: string,
  ref: string,
  filePath: string,
): string {
  const normalizedPath = filePath.replace(/^\/+/, "");
  return isGitHubDotCom(hostname)
    ? `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${normalizedPath}`
    : `https://${hostname}/raw/${owner}/${repo}/${ref}/${normalizedPath}`;
}

export async function ghFetch(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    let hostname = "remote host";
    try {
      hostname = new URL(url).hostname;
    } catch {
      // Keep the fallback host label when URL parsing fails.
    }
    throw new Error(
      `Could not connect to ${hostname}; ensure the URL points to a GitHub or GitHub Enterprise instance`,
    );
  }
}

