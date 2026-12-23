export const clean = (s: string) => s.replace(/^(?:(?:Measurement|New):\s*)+/i, "").trim();
export const measure = (at: string) => /^(?:New:\s*)?Measurement:/i.test(at);
export const typed = (at: string) => clean(at).match(/^\[([^\]]+)\]\s+\S/)?.[1];
export const name = (at: string) => typed(at) ?? clean(at);
export const valid = (s: unknown): s is string => typeof s === "string" && !!s.trim() && s.length <= 1600;
export const fixed = new Map([["healthy","pass"], ["missing","inconclusive"], ["combined","fail"]]);

export function roles(at: string) {
	const shape = typed(at)?.split(":")[1];
	const result = measure(at) ? [...fixed.keys()] : [];
	if (shape === "limit" || shape === "both") result.push("below", "equal", "above");
	if (shape === "identity" || shape === "both") result.push("removed", "duplicate", "replaced", "reordered");
	if (shape === "both") result.push(measure(at) ? "intersection" : "combined");
	return result;
}

export function parseData(text: string) {
	const value = JSON.parse(text);
	// JSON.parse keeps the last occurrence. Reject ambiguous results, even for escaped keys.
	const stack: Set<string>[] = [];
	for (const [token] of text.matchAll(/"(?:\\.|[^"\\])*"\s*:?|[{}]/g)) {
		if (token === "{") stack.push(new Set());
		if (token === "}") stack.pop();
		if (token.endsWith(":")) {
			const field = JSON.parse(token.slice(0,-1));
			if (stack.at(-1)?.has(field)) throw Error("Duplicate result field");
			stack.at(-1)?.add(field);
		}
	}
	return value;
}

type Challenge = { role: string; input: string; expected: string; observed?: string };
export function controls(at: string): Challenge[] {
	return roles(at).map(role => ({ role, input: "", expected: measure(at) ? fixed.get(role) ?? "" : "", observed: "" }));
}
export function controlProblem(at: string, rows: Challenge[] = []) {
	const required = controls(at);
	if (!Array.isArray(rows) || rows.length !== required.length) return "supply each control for " + at;
	const inputs = new Set<string>();
	for (const [i, { role, expected }] of required.entries()) {
		const got = rows[i];
		if (!got || got.role !== role || !valid(got.input) || !valid(got.expected) ||
			(expected && got.expected !== expected) || got.observed !== got.expected) return "check the " + role + " control";
		inputs.add(got.input.trim().replace(/\s+/g, " ").toLowerCase());
	}
	if (inputs.size !== rows.length) return "use distinct control inputs";
}
