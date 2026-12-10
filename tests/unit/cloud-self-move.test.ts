/**
 * A key moved onto itself on S3 or GCS (the same key once normalised) stays
 * where it is: no copy, no delete, only a visibility asked for applies.
 */
import { describe, expect, it } from "vitest";
import {
	fakeProvider,
	gcsDriver,
	gcsWithToken,
	json,
	s3Driver,
} from "./fake-cloud.js";

const { answer, requests } = fakeProvider();

describe("S3Driver > move onto itself", () => {
	it("keeps the object and applies the visibility asked for", async () => {
		answer(() => new Response("", { status: 200 }));
		await s3Driver().move("docs/a.txt", "/docs//a.txt", {
			visibility: "public",
		});
		expect(requests).toEqual([
			"HEAD https://s3.us-east-1.amazonaws.com/my-bucket/docs/a.txt",
			"PUT https://s3.us-east-1.amazonaws.com/my-bucket/docs/a.txt?acl",
		]);
	});

	it("refuses a source that is not there", async () => {
		answer(() => new Response(null, { status: 404 }));
		await expect(s3Driver().move("a.txt", "./a.txt")).rejects.toMatchObject({
			code: "E_ARCHIVE_NOT_FOUND",
		});
		expect(requests.map((r) => r.split(" ")[0])).toEqual(["HEAD"]);
	});
});

describe("GcsDriver > move onto itself", () => {
	it("keeps the object and applies the visibility asked for", async () => {
		answer(gcsWithToken(() => json({ name: "docs/a.txt" })));
		await gcsDriver().move("docs/a.txt", "/docs//a.txt", {
			visibility: "public",
		});
		const calls = requests.filter((r) => !r.includes("oauth2"));
		expect(calls.map((r) => r.split(" ")[0])).toEqual(["GET", "POST"]);
		expect(calls[1]).toMatch(/\/o\/docs%2Fa\.txt\/acl$/);
	});

	it("refuses a source that is not there", async () => {
		answer(gcsWithToken(() => json({ error: "not found" }, 404)));
		await expect(gcsDriver().move("a.txt", "./a.txt")).rejects.toMatchObject({
			code: "E_ARCHIVE_NOT_FOUND",
		});
		expect(requests.some((r) => r.startsWith("DELETE "))).toBe(false);
	});
});
