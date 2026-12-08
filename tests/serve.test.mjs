import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { resolvePort, startTracker } from "../scripts/serve.mjs";

function rawRequest(port, requestPath, method = "GET") {
    return new Promise((resolve, reject) => {
        const req = http.request({ hostname: "127.0.0.1", port, path: requestPath, method }, res => {
            let body = "";
            res.setEncoding("utf8");
            res.on("data", chunk => { body += chunk; });
            res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
        });
        req.on("error", reject);
        req.end();
    });
}

test("resolvePort validates environment port values safely", () => {
    assert.equal(resolvePort(undefined), 3000);
    assert.equal(resolvePort(""), 3000);
    assert.equal(resolvePort("not-a-port"), 3000);
    assert.equal(resolvePort("-5"), 3000);
    assert.equal(resolvePort("70000"), 3000);
    assert.equal(resolvePort("8080"), 8080);
    assert.equal(resolvePort(0), 0);
});

test("dev server serves GET/HEAD with CSP/security headers and rejects bad paths, methods, and traversal", async () => {
    const server = startTracker(0);
    await new Promise(resolve => server.once("listening", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const port = address.port;

    try {
        const home = await rawRequest(port, "/");
        assert.equal(home.status, 200);
        assert.match(String(home.headers["content-type"] ?? ""), /text\/html/);
        assert.equal(home.headers["x-content-type-options"], "nosniff");
        assert.equal(home.headers["x-frame-options"], "DENY");
        assert.match(String(home.headers["content-security-policy"] ?? ""), /default-src 'self'/);
        assert.equal(home.headers["permissions-policy"], "camera=(), microphone=(), geolocation=()");
        assert.match(home.body, /Fitness Tracker/);

        const head = await rawRequest(port, "/", "HEAD");
        assert.equal(head.status, 200);
        assert.ok(Number(head.headers["content-length"]) > 0);
        assert.equal(head.body, "");

        const png = await rawRequest(port, "/apple-touch-icon.png", "HEAD");
        assert.equal(png.status, 200);
        assert.equal(png.headers["content-type"], "image/png");
        assert.ok(Number(png.headers["content-length"]) > 0);

        const post = await rawRequest(port, "/", "POST");
        assert.equal(post.status, 405);
        assert.equal(post.headers.allow, "GET, HEAD");

        const missing = await rawRequest(port, "/does-not-exist.json");
        assert.equal(missing.status, 404);

        const malformed = await rawRequest(port, "/%E0%A4%A");
        assert.equal(malformed.status, 400);

        const nullByte = await rawRequest(port, "/index.html%00.txt");
        assert.equal(nullByte.status, 400);

        const traversal = await rawRequest(port, "/%2e%2e/package.json");
        assert.equal(traversal.status, 403);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});
