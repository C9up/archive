/**
 * A provider that refuses or fails a DELETE or a HEAD: S3 and GCS say so
 * rather than reading it as "absent", and a move whose copy landed but whose
 * source delete failed says it stopped half-way. A deleteAll that left keys
 * behind says which.
 */
import { describe, expect, it } from "vitest";
import {
	type Answer,
	fakeProvider,
	gcsDriver,
	gcsWithToken,
	json,
	s3Driver,
} from "./fake-cloud.js";

const { answer, requests } = fakeProvider();

describe("S3Driver > a refused DELETE or HEAD", () => {
	it("move reports a copy whose source delete was refused", async () => {
		answer((_url, method) =>
			method === "DELETE"
				? new Response("<Error><Code>AccessDenied</Code></Error>", {
						status: 403,
					})
				: new Response("", { status: 200 }),
		);
		const error = await s3Driver()
			.move("a.txt", "b.txt")
			.then(
				() => undefined,
				(failure: unknown) => failure,
			);
		expect(error).toMatchObject({
			code: "E_ARCHIVE_MOVE_INCOMPLETE",
			message:
				"move('a.txt' -> 'b.txt'): the copy is in place but the source could not be deleted, so both objects exist.",
			cause: { code: "E_ARCHIVE_REMOTE_FAILED", providerStatus: 403 },
		});
		expect(requests.map((r) => r.split(" ")[0])).toEqual([
			"GET",
			"PUT",
			"DELETE",
		]);
	});

	it("delete throws on a refusal and still answers false on a 404", async () => {
		answer(() => new Response("", { status: 503 }));
		await expect(s3Driver().delete("a.txt")).rejects.toMatchObject({
			code: "E_ARCHIVE_REMOTE_FAILED",
			providerStatus: 503,
		});
		answer(() => new Response("", { status: 404 }));
		expect(await s3Driver().delete("a.txt")).toBe(false);
	});

	it("exists throws on a 403 or a 5xx instead of answering false", async () => {
		for (const status of [403, 500]) {
			answer(() => new Response(null, { status }));
			await expect(s3Driver().exists("a.txt")).rejects.toMatchObject({
				code: "E_ARCHIVE_REMOTE_FAILED",
				providerStatus: status,
			});
		}
		answer(() => new Response(null, { status: 404 }));
		expect(await s3Driver().exists("a.txt")).toBe(false);
		answer(() => new Response(null, { status: 200 }));
		expect(await s3Driver().exists("a.txt")).toBe(true);
	});
});

describe("GcsDriver > a refused DELETE", () => {
	/** An object without ACL, a copy that lands, and `onDelete` for a DELETE. */
	const bucket = (onDelete: () => Response): Answer =>
		gcsWithToken((_url, method) =>
			method === "DELETE" ? onDelete() : json({ name: "a.txt" }),
		);

	it("move reports a copy whose source delete was refused", async () => {
		answer(bucket(() => new Response("forbidden", { status: 403 })));
		await expect(gcsDriver().move("a.txt", "b.txt")).rejects.toMatchObject({
			code: "E_ARCHIVE_MOVE_INCOMPLETE",
			cause: { code: "E_ARCHIVE_REMOTE_FAILED", providerStatus: 403 },
		});
		expect(
			requests.some((r) => r.startsWith("POST ") && r.includes("/copyTo/")),
		).toBe(true);
		expect(requests.filter((r) => r.startsWith("DELETE "))).toHaveLength(1);
	});

	it("delete throws on a refusal and still answers false on a 404", async () => {
		const driver = gcsDriver();
		answer(bucket(() => new Response("", { status: 500 })));
		await expect(driver.delete("a.txt")).rejects.toMatchObject({
			code: "E_ARCHIVE_REMOTE_FAILED",
			providerStatus: 500,
		});
		answer(bucket(() => new Response("", { status: 404 })));
		expect(await driver.delete("a.txt")).toBe(false);
	});
});

describe("deleteAll > keys the provider refused", () => {
	const keys = Array.from({ length: 12 }, (_, i) => `logs/${i}.txt`);

	it("S3 throws on the per-key errors of a 200 DeleteObjects answer", async () => {
		const listing = `<ListBucketResult>${keys
			.map((key) => `<Contents><Key>${key}</Key></Contents>`)
			.join("")}<IsTruncated>false</IsTruncated></ListBucketResult>`;
		const refusals = (count: number) =>
			`<DeleteResult>${keys
				.slice(0, count)
				.map(
					(key) =>
						`<Error><Key>${key}</Key><Code>AccessDenied</Code><Message>Access Denied</Message></Error>`,
				)
				.join("")}</DeleteResult>`;
		const refused = (key: string) => `"${key}" (AccessDenied)`;
		for (const [count, list] of [
			[1, refused("logs/0.txt")],
			[12, `${keys.slice(0, 10).map(refused).join(", ")} and 2 more`],
		] as const) {
			answer((_url, method) =>
				method === "POST"
					? new Response(refusals(count), { status: 200 })
					: new Response(listing, { status: 200 }),
			);
			await expect(s3Driver().deleteAll("logs")).rejects.toMatchObject({
				code: "E_ARCHIVE_REMOTE_FAILED",
				providerStatus: 200,
				message: `S3 DeleteObjects could not delete ${count} key(s): ${list}`,
			});
		}
		answer((_url, method) =>
			method === "POST"
				? new Response("<DeleteResult></DeleteResult>", { status: 200 })
				: new Response(listing, { status: 200 }),
		);
		await expect(s3Driver().deleteAll("logs")).resolves.toBeUndefined();
	});

	it("GCS throws when a key of the prefix cannot be deleted", async () => {
		answer(
			gcsWithToken((url, method) => {
				if (method === "DELETE") {
					return url.endsWith("/o/logs%2F1.txt")
						? new Response("forbidden", { status: 403 })
						: new Response(null, { status: 204 });
				}
				return json({ items: keys.slice(0, 3).map((name) => ({ name })) });
			}),
		);
		await expect(gcsDriver().deleteAll("logs")).rejects.toMatchObject({
			code: "E_ARCHIVE_REMOTE_FAILED",
			providerStatus: 403,
		});
		expect(requests.filter((r) => r.startsWith("DELETE "))).toHaveLength(2);
	});
});
