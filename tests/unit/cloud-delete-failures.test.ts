/**
 * A provider that refuses or fails a DELETE or a HEAD: S3 and GCS say so
 * rather than reading it as "absent", and a move whose copy landed but whose
 * source delete failed says it stopped half-way.
 */
import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GcsDriver, S3Driver } from "../../src/index.js";

/** What the fake provider answers for one request. */
type Answer = (url: string, method: string) => Response;

let fetchSpy: ReturnType<typeof vi.spyOn>;
const requests: string[] = [];

function provider(answer: Answer): void {
	fetchSpy.mockImplementation(
		async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			requests.push(`${method} ${url}`);
			return answer(url, method);
		},
	);
}

beforeEach(() => {
	requests.length = 0;
	// An unmocked call fails rather than reaching the real provider.
	fetchSpy = vi
		.spyOn(globalThis, "fetch")
		.mockRejectedValue(new Error("unmocked network call"));
});

afterEach(() => {
	fetchSpy.mockRestore();
});

describe("S3Driver > a refused DELETE or HEAD", () => {
	const s3 = () =>
		new S3Driver({
			bucket: "my-bucket",
			region: "us-east-1",
			accessKeyId: "AKIATEST",
			secretAccessKey: "secret",
		});

	it("move reports a copy whose source delete was refused", async () => {
		provider((_url, method) =>
			method === "DELETE"
				? new Response("<Error><Code>AccessDenied</Code></Error>", {
						status: 403,
					})
				: new Response("", { status: 200 }),
		);
		const error = await s3()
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
		provider(() => new Response("", { status: 503 }));
		await expect(s3().delete("a.txt")).rejects.toMatchObject({
			code: "E_ARCHIVE_REMOTE_FAILED",
			providerStatus: 503,
		});
		provider(() => new Response("", { status: 404 }));
		expect(await s3().delete("a.txt")).toBe(false);
	});

	it("exists throws on a 403 or a 5xx instead of answering false", async () => {
		for (const status of [403, 500]) {
			provider(() => new Response(null, { status }));
			await expect(s3().exists("a.txt")).rejects.toMatchObject({
				code: "E_ARCHIVE_REMOTE_FAILED",
				providerStatus: status,
			});
		}
		provider(() => new Response(null, { status: 404 }));
		expect(await s3().exists("a.txt")).toBe(false);
		provider(() => new Response(null, { status: 200 }));
		expect(await s3().exists("a.txt")).toBe(true);
	});
});

describe("GcsDriver > a refused DELETE", () => {
	const gcs = () => {
		const { privateKey } = generateKeyPairSync("rsa", {
			modulusLength: 2048,
			publicKeyEncoding: { type: "spki", format: "pem" },
			privateKeyEncoding: { type: "pkcs8", format: "pem" },
		});
		return new GcsDriver({
			bucket: "my-bucket",
			serviceAccount: {
				client_email: "test@test.iam.gserviceaccount.com",
				private_key: privateKey,
			},
		});
	};

	/** A token, an object without ACL, a copy that lands, and `onDelete` for a DELETE. */
	const bucket =
		(onDelete: () => Response): Answer =>
		(url, method) => {
			if (url.includes("oauth2")) {
				return new Response(
					JSON.stringify({ access_token: "t", expires_in: 3600 }),
					{ status: 200, headers: { "content-type": "application/json" } },
				);
			}
			if (method === "DELETE") return onDelete();
			return new Response(JSON.stringify({ name: "a.txt" }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		};

	it("move reports a copy whose source delete was refused", async () => {
		provider(bucket(() => new Response("forbidden", { status: 403 })));
		await expect(gcs().move("a.txt", "b.txt")).rejects.toMatchObject({
			code: "E_ARCHIVE_MOVE_INCOMPLETE",
			cause: { code: "E_ARCHIVE_REMOTE_FAILED", providerStatus: 403 },
		});
		expect(
			requests.some((r) => r.startsWith("POST ") && r.includes("/copyTo/")),
		).toBe(true);
		expect(requests.filter((r) => r.startsWith("DELETE "))).toHaveLength(1);
	});

	it("delete throws on a refusal and still answers false on a 404", async () => {
		const driver = gcs();
		provider(bucket(() => new Response("", { status: 500 })));
		await expect(driver.delete("a.txt")).rejects.toMatchObject({
			code: "E_ARCHIVE_REMOTE_FAILED",
			providerStatus: 500,
		});
		provider(bucket(() => new Response("", { status: 404 })));
		expect(await driver.delete("a.txt")).toBe(false);
	});
});
