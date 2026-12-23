import { expect, test } from "bun:test";
import { roles, collect, template, verify, readTrace, freshControl, ruleProblem, focus, decisions, progress, planSize } from "./evidence.ts";
import { planEvidence } from "./roster.ts";
import { parseData } from "./checks.ts";
import { capOptions } from "./cap-decision.ts";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const binding = { stage: "diff", base: "main", tree: "candidate", plan: "design docs/test.md" };
const at = "[AC1@expiry:limit] deadline";
const item = { at, input: "exact deadline", before: "late", expected: "on time" };
const finding = "BLOCKING: boundary\nRepair case: " + JSON.stringify(item);
const one = { id: "diff 1 local-x 1", issue: finding };
const two = { ...one, id: "diff 2 other 1" };
const cases = collect([one, two]);
test("one check per case, retaining every source and each boundary", () => {
	expect(cases).toHaveLength(1);
	expect(cases[0].sources).toEqual([one.id, two.id]);
	expect(roles(at)).toEqual(["below", "equal", "above"]);
	expect(roles("Measurement: [AC2@count:both] membership")).toEqual(["healthy", "missing", "combined", "below", "equal", "above", "removed", "duplicate", "replaced", "reordered", "intersection"]);
	expect(progress([one], [two])).toEqual({ repeated: 1, added: 0, absent: 0 });
});
test("reject stale, incomplete, contradictory and simulated diff results", () => {
	const draft = template(binding, cases);
	const row = draft.checks[0];
	row.reference = "run deadline fixture";
	row.neighbor = { input: "next day", expected: "late", observed: "late" };
	row.original.observed = "on time";
	row.challenges = ["below", "equal", "above"].map((role,i) => ({
		role, input: role, expected: i === 2 ? "late" : "on time", observed: i === 2 ? "late" : "on time"
	}));
	expect(() => verify(binding, cases, draft)).toThrow();
	row.kind = "run";
	expect(() => verify(binding, cases, draft)).not.toThrow();
	expect(() => verify({...binding, tree: "changed"}, cases, draft)).toThrow();
	expect(() => verify(binding, collect([two]), draft)).toThrow();
	row.challenges[1].observed = "late";
	expect(() => verify(binding, cases, draft)).toThrow();
	row.challenges.pop();
	row.challenges[1].observed = "on time";
	expect(() => verify(binding, cases, draft)).toThrow();
});
test("focus only unchanged criteria and exact wording changes on the same base", () => {
	const source = collect([{ ...one, issue: finding.replace(at, "Plan wording at design docs/test.md:5") }]);
	const change = { plan: binding.plan, sameBase: true, samePromise: true, files: [binding.plan], lines: [5] };
	expect(focus(source, change)).toBe(true);
	for (const other of [{sameBase:false}, {samePromise:false}, {files:["lib.ts"]}, {lines:[5,6]}])
		expect(focus(source, {...change, ...other})).toBe(false);
	expect(focus(cases, change)).toBe(false);
});
test("preserve decision keys, ignore fenced examples and count the actual plan", () => {
	const line = "Repair rule: AC1@expiry:limit | last valid day";
	expect(decisions("~~~\n"+line+"\n~~~").size).toBe(0);
	expect(() => decisions(line+"\n"+line)).toThrow();
	expect(planSize("Plan size: small\nOne line.\n").form).toBe("small");
});

test("a result must come from the right trace and the right input", () => {
	const sheet = template(binding, collect([{...one, issue: finding.replace(at, "deadline")}]));
	const check = sheet.checks[0];
	check.kind = "run";
	check.reference = "check.ts";
	check.neighbor = {input: "next day", expected: "late", observed: ""};
	check.original.observed = "on time";
	const samples = [{input: "exact deadline", observed: "late"}, {input:"next day", observed:"late"}];
	const trace = { version: sheet.version, tree: binding.tree, results: [{ executed: true, at: "deadline", samples }] };
	const validate = () => verify(binding, collect([{...one, issue: finding.replace(at, "deadline")}]), readTrace(sheet, trace));
	expect(validate).toThrow(/differ/);
	samples[0].observed = "on time";
	expect(validate).not.toThrow();
	samples[1].input = "today";
	expect(validate).toThrow(/Missing observation/);
	expect(() => parseData('{"value":0,"\\u0076alue":1}')).toThrow(/Duplicate/);
});

test("custom seats retain the active decision and reject an accidental rename", () => {
	const active = decisions("Repair rule: AC1@expiry:limit | last valid day");
	expect(ruleProblem(finding, active, cases)).toBeUndefined();
	const changed = finding.replace("boundary", "[Open: diff 1 local-x 1]").replace("expiry", "new-limit");
	expect(ruleProblem(changed, active, cases)).toMatch(/Keep/);
	expect(ruleProblem(finding.split("\n")[0], active, cases)).toMatch(/Repair case/);
});

test("route a moved citation to one source, never to implementation", () => {
	const path = "design docs/plan.md";
	const line = "Owner: Review Team | Due: 2031-01-02";
	const raw = JSON.stringify([{ stage:"post-release", source:path+":1", detail:"count", owner:"Review Team", due:"2031-01-02" }]);
	const route = (plan: string, value = raw) => planEvidence("Could not verify: " + value, value, plan, () => true, path);
	expect(route(line).kind).toBe("settled");
	expect(route("# plan\n"+line)).toEqual({kind:"recover",targets:[path+":2"]});
	expect(route("# plan\n"+line+"\n"+line).kind).toBe("unknown");
	expect(route("reader", "Retrieve: lib/check.ts:2").kind).toBe("recover");
	expect(route("reader", "Retrieve: ../check.ts:2").kind).toBe("unknown");
	expect(route("reader", "Unclear product decision").kind).toBe("unknown");
});

test("the smaller choice needs two probes on this version, using the same controls", () => {
	const dir = mkdtempSync(join(tmpdir(), "paired-checks-"));
	const pair = (file: string) => ({
		at: "deadline", reference:"probe",
		original:{ ...item, result:{file,path:["a","original"]} },
		neighbor:{input:"next",expected:"late",result:{file,path:["a","neighbor"]}},
	});
	const input = {kind:"repair", issue:finding.replace(at,"deadline"), evidence:"probe", next:"repair", checks:pair("primary.json"), smallerChecks:pair("smaller.json")};
	const packet = {promise:"deadline", previous:"change", smallerFix:"reuse", findings:{a:input}};
	const options = () => capOptions(structuredClone(packet), packet.findings, packet.promise, "diff", false, dir, undefined, "current");
	const save = (choice:string, version:string, repair:string) => writeFileSync(join(dir,choice+".json"),JSON.stringify({
		choice,version,a:{repair,originalInput:item.input,neighborInput:"next",original:"on time",neighbor:"late"}
	}));
	save("primary","current","repair");
	save("smaller","stale","reuse");
	expect(options().narrow).toBeUndefined();
	save("smaller","current","reuse");
	expect(options().narrow).toBeDefined();
});

test("a repeated failure needs a new control, even after it gets a different seat", () => {
	const prior = template(binding, collect([one]));
	prior.checks[0].neighbor.input = "yesterday";
	const sample = {input:"yesterday", expected:"pass", observed:"pass"};
	const check = () => freshControl(cases, prior, "diff 2", { [two.id]: sample });
	expect(check).toThrow(/new neighbor/);
	sample.input = "exact deadline";
	expect(check).toThrow(/new neighbor/);
	sample.input = "tomorrow";
	expect(check).not.toThrow();
	expect(ruleProblem(finding.replace("expiry","other"), new Map(), cases)).toMatch(/Reuse/);
});
