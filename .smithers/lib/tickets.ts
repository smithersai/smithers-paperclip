import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const ticketFilePattern = /^\d{3}-.+\.md$/;
const metadataLinePattern = /^([A-Za-z][A-Za-z0-9 _-]*):\s*(.*)$/;
const orderedTicketPattern = /^\d+\.\s+`(\d{3}-[^`]+\.md)`/;

const allImplementationDependencyToken = "__all_implementation__";
const dependencyPrefixToken = "__prefix:";

export type Ticket = {
  id: string;
  slug: string;
  content: string;
  status: string | null;
  type: string | null;
  dependencies: string[];
  unresolvedDependencies: string[];
};

type ParsedMetadata = {
  status: string | null;
  type: string | null;
  dependencyTokens: string[];
};

type TicketWithTokens = Ticket & {
  dependencyTokens: string[];
};

function parseDependsOnLines(lines: string[], startIndex: number): { values: string[]; nextIndex: number } {
  const values: string[] = [];
  let index = startIndex;

  while (index < lines.length) {
    const line = lines[index].trim();

    if (line.startsWith("## ")) break;
    if (line.length === 0) {
      index += 1;
      continue;
    }
    if (metadataLinePattern.test(line)) break;

    const bulletMatch = line.match(/^-\s+(.+)$/);
    if (bulletMatch) values.push(bulletMatch[1].trim());
    index += 1;
  }

  return { values, nextIndex: index - 1 };
}

function normalizeDependencyToken(rawDependency: string): string[] {
  const cleaned = rawDependency.replace(/`/g, "").trim();
  if (!cleaned || /^none$/i.test(cleaned)) return [];
  if (/^all implementation tickets$/i.test(cleaned)) return [allImplementationDependencyToken];

  const fullTicketMatch = cleaned.match(/\b\d{3}-[a-z0-9][a-z0-9-]*\.md\b/i);
  if (fullTicketMatch) return [fullTicketMatch[0]];

  const ticketNumberMatch = cleaned.match(/\b(\d{3})\b/);
  if (ticketNumberMatch) return [`${dependencyPrefixToken}${ticketNumberMatch[1]}`];

  return [];
}

function normalizeDependencyTokens(rawDependencies: string): string[] {
  return rawDependencies.split(/[,;]|\s+and\s+/i).flatMap((value) => normalizeDependencyToken(value));
}

function parseTicketMetadata(content: string): ParsedMetadata {
  const lines = content.split(/\r?\n/);
  const metadata: ParsedMetadata = {
    status: null,
    type: null,
    dependencyTokens: [],
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (line.startsWith("## ")) break;

    const metadataMatch = line.match(metadataLinePattern);
    if (!metadataMatch) continue;

    const key = metadataMatch[1].toLowerCase();
    const value = metadataMatch[2].trim();

    if (key === "status") {
      metadata.status = value.length > 0 ? value.toLowerCase() : null;
      continue;
    }

    if (key === "type") {
      metadata.type = value.length > 0 ? value.toLowerCase() : null;
      continue;
    }

    if (key !== "depends on") continue;
    if (value.length > 0) {
      metadata.dependencyTokens.push(...normalizeDependencyTokens(value));
      continue;
    }

    const parsedDepends = parseDependsOnLines(lines, index + 1);
    for (const dependency of parsedDepends.values) {
      metadata.dependencyTokens.push(...normalizeDependencyTokens(dependency));
    }
    index = parsedDepends.nextIndex;
  }

  return metadata;
}

function parseIndexTicketOrder(indexContent: string): string[] {
  return indexContent
    .split(/\r?\n/)
    .map((line) => {
      const match = line.match(orderedTicketPattern);
      return match ? match[1] : null;
    })
    .filter((value): value is string => Boolean(value));
}

function sortByIndexOrder(tickets: TicketWithTokens[], order: string[]): TicketWithTokens[] {
  const orderMap = new Map<string, number>();
  order.forEach((ticketId, index) => orderMap.set(ticketId, index));

  const withNumericPrefix = (id: string) => Number.parseInt(id.slice(0, 3), 10);

  return [...tickets].sort((left, right) => {
    const leftOrder = orderMap.get(left.id);
    const rightOrder = orderMap.get(right.id);

    if (leftOrder !== undefined && rightOrder !== undefined) return leftOrder - rightOrder;
    if (leftOrder !== undefined) return -1;
    if (rightOrder !== undefined) return 1;

    return withNumericPrefix(left.id) - withNumericPrefix(right.id);
  });
}

function resolveDependencies(
  ticket: TicketWithTokens,
  allTickets: TicketWithTokens[],
): Pick<Ticket, "dependencies" | "unresolvedDependencies"> {
  const byId = new Map<string, TicketWithTokens>(allTickets.map((value) => [value.id, value]));
  const byPrefix = new Map<string, string>(allTickets.map((value) => [value.id.slice(0, 3), value.id]));
  const resolved: string[] = [];
  const unresolved = new Set<string>();

  const addDependency = (dependency: string) => {
    if (!dependency || dependency === ticket.id) return;
    if (!resolved.includes(dependency)) resolved.push(dependency);
  };

  for (const dependencyToken of ticket.dependencyTokens) {
    if (dependencyToken === allImplementationDependencyToken) {
      for (const candidate of allTickets) {
        if (candidate.id !== ticket.id && candidate.type === "implementation") addDependency(candidate.id);
      }
      continue;
    }

    if (dependencyToken.startsWith(dependencyPrefixToken)) {
      const prefix = dependencyToken.slice(dependencyPrefixToken.length);
      const dependency = byPrefix.get(prefix);
      if (dependency) addDependency(dependency);
      else unresolved.add(prefix);
      continue;
    }

    if (byId.has(dependencyToken)) addDependency(dependencyToken);
    else unresolved.add(dependencyToken);
  }

  return { dependencies: resolved, unresolvedDependencies: [...unresolved] };
}

export function discoverTickets(ticketsDir = resolve(process.cwd(), ".smithers/tickets")): Ticket[] {
  let ticketFiles: string[] = [];
  try {
    ticketFiles = readdirSync(ticketsDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && ticketFilePattern.test(entry.name))
      .map((entry) => entry.name);
  } catch {
    return [];
  }

  const parsedTickets: TicketWithTokens[] = [];
  for (const file of ticketFiles) {
    const content = readFileSync(resolve(ticketsDir, file), "utf8");
    const metadata = parseTicketMetadata(content);
    parsedTickets.push({
      id: file,
      slug: file.replace(/\.md$/, ""),
      content,
      status: metadata.status,
      type: metadata.type,
      dependencies: [],
      unresolvedDependencies: [],
      dependencyTokens: metadata.dependencyTokens,
    });
  }

  const indexContent = parsedTickets.find((ticket) => ticket.id === "000-index.md")?.content ?? "";
  const orderedTicketIds = parseIndexTicketOrder(indexContent);
  const orderedTickets = sortByIndexOrder(parsedTickets, orderedTicketIds);

  return orderedTickets.map((ticket) => ({
    id: ticket.id,
    slug: ticket.slug,
    content: ticket.content,
    status: ticket.status,
    type: ticket.type,
    ...resolveDependencies(ticket, orderedTickets),
  }));
}
