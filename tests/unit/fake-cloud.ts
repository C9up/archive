/**
 * A fetch-level fake of S3 and GCS for unit tests: no account, no network.
 */
import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, vi } from "vitest";
import { GcsDriver, S3Driver } from "../../src/index.js";

/** What the fake provider answers for one request. */
export type Answer = (url: string, method: string) => Response;

/**
 * Replace `fetch` for every test of the calling file. `answer` sets what the
 * provider replies; `requests` logs each call as `METHOD url`, reset before
 * each test. An unanswered call fails rather than reaching a real provider.
 */
export function fakeProvider(): {
	answer: (answer: Answer) => void;
	requests: string[];
} {
	let fetchSpy: ReturnType<typeof vi.spyOn>;
	const requests: string[] = [];
	beforeEach(() => {
		requests.length = 0;
		fetchSpy = vi
			.spyOn(globalThis, "fetch")
			.mockRejectedValue(new Error("unmocked network call"));
	});
	afterEach(() => {
		fetchSpy.mockRestore();
	});
	return {
		requests,
		answer(answer) {
			fetchSpy.mockImplementation(
				async (input: string | URL | Request, init?: RequestInit) => {
					const url = String(input);
					const method = init?.method ?? "GET";
					requests.push(`${method} ${url}`);
					return answer(url, method);
				},
			);
		},
	};
}

export function s3Driver(): S3Driver {
	return new S3Driver({
		bucket: "my-bucket",
		region: "us-east-1",
		accessKeyId: "AKIATEST",
		secretAccessKey: "secret",
	});
}

export function gcsDriver(): GcsDriver {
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
}

export function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

/** GCS: grants the OAuth token, then hands every other request to `answer`. */
export function gcsWithToken(answer: Answer): Answer {
	return (url, method) =>
		url.includes("oauth2")
			? json({ access_token: "t", expires_in: 3600 })
			: answer(url, method);
}
