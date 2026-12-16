import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { SignedXml } from "xml-crypto";
import { handleSamlAuth } from "@/lib/saml-auth";

const origin = "https://fresh-cap.example";
const issuer = "https://identity.example/saml";
const acs = `${origin}/api/auth/saml/acs`;
const metadata = `${origin}/api/auth/saml/metadata`;
const { challenges, grant, config, accountLoginMethod } = vi.hoisted(() => ({
	challenges: new Map<string, Date>(),
	grant: vi.fn(),
	config: { idpCert: "" },
	accountLoginMethod: vi.fn(),
}));

vi.mock("@cap/database", () => ({
	db: () => ({
		select: () => ({
			from: () => ({
				where: () => ({
					limit: () =>
						[...challenges.values()].map((createdAt) => ({ createdAt })),
				}),
			}),
		}),
	}),
}));
vi.mock("@cap/database/auth/auth-challenges", () => ({
	hashChallenge: (_purpose: string, value: string) => value,
	storeChallenge: ({ challenge }: { challenge: string }) => {
		challenges.set(challenge, new Date());
	},
	consumeChallenge: ({ challenge }: { challenge: string }) =>
		challenges.delete(challenge),
}));
vi.mock("@cap/database/auth/saml-login", () => ({
	SAML_GRANT_COOKIE: "__Host-fresh-cap-saml-grant",
	SAML_LOGIN_TTL_SECONDS: 300,
	issueSamlLoginGrant: grant,
	samlAccountLoginMethod: accountLoginMethod,
	samlConfiguration: () => ({
		origin: "https://fresh-cap.example",
		entryPoint: "https://identity.example/login",
		idpIssuer: "https://identity.example/saml",
		organizationId: "organization-id",
		emailAttribute: "email",
		idpCert: config.idpCert,
	}),
}));
vi.mock("@/lib/rate-limit", () => ({ isRateLimited: () => false }));

let key: string;
let certFolder: string;
beforeAll(() => {
	certFolder = mkdtempSync(join(tmpdir(), "fresh-cap-saml-test-"));
	const keyPath = join(certFolder, "key.pem");
	const certPath = join(certFolder, "cert.pem");
	execFileSync(
		"openssl",
		[
			"req",
			"-x509",
			"-newkey",
			"rsa:2048",
			"-nodes",
			"-days",
			"1",
			"-subj",
			"/CN=Fresh Cap SAML fixture",
			"-keyout",
			keyPath,
			"-out",
			certPath,
		],
		{ stdio: "ignore" },
	);
	key = readFileSync(keyPath, "utf8");
	config.idpCert = readFileSync(certPath, "utf8");
});
afterAll(() => rmSync(certFolder, { recursive: true, force: true }));

it("starts an eligible email-first SAML sign-in with a login hint", async () => {
	accountLoginMethod.mockResolvedValueOnce("saml");
	const result = await handleSamlAuth(
		new NextRequest(`${origin}/api/auth/saml/start`, {
			method: "POST",
			body: new URLSearchParams({
				email: "Employee@Example.com",
				next: "/s/video",
			}),
		}),
		"start",
	);
	expect(result.status).toBe(303);
	const redirect = new URL(result.headers.get("location") ?? "");
	expect(redirect.origin).toBe("https://identity.example");
	expect(redirect.searchParams.get("login_hint")).toBe("employee@example.com");
	expect(result.cookies.get("__Host-fresh-cap-saml-state")?.value).toMatch(
		/\.\/s\/video$/,
	);
});

it("keeps an invited email-code viewer on Fresh Cap if they post to the SAML start route", async () => {
	accountLoginMethod.mockResolvedValueOnce("email");
	const result = await handleSamlAuth(
		new NextRequest(`${origin}/api/auth/saml/start`, {
			method: "POST",
			body: new URLSearchParams({
				email: "viewer@example.net",
				next: "/s/video",
			}),
		}),
		"start",
	);
	expect(result.headers.get("location")).toBe(
		`${origin}/login?next=%2Fs%2Fvideo&error=SsoSignInFailed`,
	);
	expect(result.cookies.get("__Host-fresh-cap-saml-state")).toBeUndefined();
});

async function startSignIn() {
	const response = await handleSamlAuth(
		new NextRequest(`${origin}/api/auth/saml/start?next=%2Fdashboard%2Fcaps`),
		"start",
	);
	expect(response.status).toBe(303);
	const destination = new URL(response.headers.get("location") ?? "");
	expect(destination.origin).toBe("https://identity.example");
	const requestXml = inflateRawSync(
		Buffer.from(destination.searchParams.get("SAMLRequest") ?? "", "base64"),
	).toString();
	const requestId = requestXml.match(/\bID="([\w-]+)"/)?.[1];
	if (!requestId) throw new Error("Missing request id");
	const state = response.cookies.get("__Host-fresh-cap-saml-state");
	if (!state) throw new Error("Missing state cookie");
	expect(state.sameSite).toBe("none");
	expect(state.secure).toBe(true);
	expect(state.httpOnly).toBe(true);
	return {
		requestId,
		cookie: `${state.name}=${encodeURIComponent(state.value)}`,
	};
}

function signedResponse(requestId: string, audience = metadata) {
	const issued = new Date().toISOString();
	const expires = new Date(Date.now() + 60_000).toISOString();
	const xml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_response" InResponseTo="${requestId}" Version="2.0" IssueInstant="${issued}" Destination="${acs}">
<saml:Issuer>${issuer}</saml:Issuer>
<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success" /></samlp:Status>
<saml:Assertion ID="_assertion" Version="2.0" IssueInstant="${issued}">
<saml:Issuer>${issuer}</saml:Issuer>
<saml:Subject><saml:NameID>employee-id</saml:NameID><saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData Recipient="${acs}" InResponseTo="${requestId}" NotOnOrAfter="${expires}"/></saml:SubjectConfirmation></saml:Subject>
<saml:Conditions NotBefore="${issued}" NotOnOrAfter="${expires}"><saml:AudienceRestriction><saml:Audience>${audience}</saml:Audience></saml:AudienceRestriction></saml:Conditions>
<saml:AuthnStatement AuthnInstant="${issued}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>
<saml:AttributeStatement><saml:Attribute Name="email"><saml:AttributeValue>employee@example.com</saml:AttributeValue></saml:Attribute><saml:Attribute Name="groups"><saml:AttributeValue>Employees</saml:AttributeValue><saml:AttributeValue>Fresh Cap Admins</saml:AttributeValue></saml:Attribute></saml:AttributeStatement>
</saml:Assertion></samlp:Response>`;
	const signer = new SignedXml({
		privateKey: key,
		canonicalizationAlgorithm: "http://www.w3.org/2001/10/xml-exc-c14n#",
		signatureAlgorithm: "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
	});
	signer.addReference({
		xpath: "//*[local-name()='Assertion']",
		transforms: [
			"http://www.w3.org/2000/09/xmldsig#enveloped-signature",
			"http://www.w3.org/2001/10/xml-exc-c14n#",
		],
		digestAlgorithm: "http://www.w3.org/2001/04/xmlenc#sha256",
	});
	signer.computeSignature(xml, {
		location: {
			reference: "//*[local-name()='Assertion']/*[local-name()='Issuer']",
			action: "after",
		},
	});
	return Buffer.from(signer.getSignedXml()).toString("base64");
}

function submitAssertion(assertion: string, cookie: string) {
	return handleSamlAuth(
		new NextRequest(acs, {
			method: "POST",
			headers: { cookie },
			body: new URLSearchParams({ SAMLResponse: assertion }),
		}),
		"acs",
	);
}

it("exchanges a valid assertion for a login grant once", async () => {
	grant.mockResolvedValue("opaque-grant");
	const { requestId, cookie } = await startSignIn();
	const assertion = signedResponse(requestId);
	const responses = await Promise.all([
		submitAssertion(assertion, cookie),
		submitAssertion(assertion, cookie),
	]);
	const accepted = responses.filter((response) =>
		response.cookies.get("__Host-fresh-cap-saml-grant"),
	);
	expect(accepted).toHaveLength(1);
	expect(accepted[0]?.headers.get("location")).toBe(
		`${origin}/login?next=%2Fdashboard%2Fcaps&saml=1`,
	);
	expect(grant).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({
			email: "employee@example.com",
			groups: ["Employees", "Fresh Cap Admins"],
		}),
		expect.objectContaining({ organizationId: "organization-id" }),
	);
});

it("rejects an assertion for a different audience", async () => {
	const { requestId, cookie } = await startSignIn();
	const response = await submitAssertion(
		signedResponse(requestId, "https://other.example/metadata"),
		cookie,
	);
	expect(response.headers.get("location")).toBe(
		`${origin}/login?next=%2Fdashboard%2Fcaps&error=SsoSignInFailed`,
	);
	expect(grant).not.toHaveBeenCalled();
});

it("rejects a valid assertion from a different browser flow", async () => {
	const { requestId } = await startSignIn();
	const { cookie } = await startSignIn();
	const response = await submitAssertion(signedResponse(requestId), cookie);
	expect(response.cookies.get("__Host-fresh-cap-saml-grant")).toBeUndefined();
	expect(grant).not.toHaveBeenCalled();
});
