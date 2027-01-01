// What an AI app can get from the MCP server at /mcp (worker/mcp.ts), and how the
// owner's sign-in page (worker/login.ts) says it. Only data, so both can import it.
import { site } from "../src/data/site";
import type { GrantRequest } from "./login";

/** The address of the MCP server. Apps name it in the `resource` of a sign-in (RFC 8707). */
export const MCP_RESOURCE = `${site.url}/mcp`;
/** Where RFC 9728 puts the document that sends an app to the authorization server. */
export const MCP_METADATA = `${site.url}/.well-known/oauth-protected-resource${new URL(MCP_RESOURCE).pathname}`;

interface McpScope {
  /** What the sign-in page calls it. */
  readonly label: string;
  /** What the owner must know before they give it. */
  readonly note: string;
  /** Whether the box starts ticked: never for what others will see, or for private files. */
  readonly ticked: boolean;
}

/**
 * One scope for each kind of access, so the owner can give one without the others.
 * They are not the scopes of Micropub and Microsub (`create`, `read`): a token
 * for one of these apps opens nothing at /mcp, and the other way round.
 */
export const MCP_SCOPES = {
  "mcp:webmentions": {
    label: "Read the webmentions that the site received",
    note: "Most of them are public on the site's pages.",
    ticked: true,
  },
  "mcp:timeline": {
    label: "Read your Microsub channels and their posts",
    note: "This shows which feeds you follow.",
    ticked: true,
  },
  "mcp:pod": {
    label: "Read all files in your Solid pod",
    note: "This includes the private ones.",
    ticked: false,
  },
  "mcp:post": {
    label: "Publish posts on the site as you",
    note: "A post is public at once, and the sites that it links to get a webmention.",
    ticked: false,
  },
} as const satisfies Record<string, McpScope>;

export type McpScopeName = keyof typeof MCP_SCOPES;
export const mcpScopeNames = Object.keys(MCP_SCOPES) as McpScopeName[];

/** Whether the app asks for a token for the MCP server. */
export function isMcpRequest(req: Pick<GrantRequest, "resources">) {
  return (req.resources ?? []).includes(MCP_RESOURCE);
}

/** The scopes of the MCP server that the app asks for. It gets no other. */
export function requestedMcpScopes(req: Pick<GrantRequest, "scopes">) {
  return mcpScopeNames.filter((name) => req.scopes.includes(name));
}
