import { readFile, writeFile } from "node:fs/promises";

const version = process.argv[2] ?? "";
const match = /^(\d+\.\d+\.\d+)(?:-preview\.[1-9]\d*)?$/.exec(version);
if (!match) {
	throw new Error("Provide a stable or preview Fresh Cap version.");
}

const manifestPath = "apps/desktop-gpui/Cargo.toml";
const manifest = await readFile(manifestPath, "utf8");
const versionLine = /^version = "([^"]+)"$/m;
if (manifest.match(versionLine)?.[1] !== match[1]) {
	throw new Error("The Fresh Cap version must match the desktop source.");
}
if (version !== match[1]) {
	await writeFile(
		manifestPath,
		manifest.replace(versionLine, `version = "${version}"`),
	);
}

const configPath = "apps/desktop-gpui/tauri.conf.json";
const config = JSON.parse(await readFile(configPath, "utf8"));
config.productName = "Fresh Cap";
config.identifier = "dev.misfitdev.fresh-cap";
delete config.plugins.updater;
delete config.plugins["deep-link"];
config.bundle.createUpdaterArtifacts = false;
await writeFile(configPath, `${JSON.stringify(config, null, "\t")}\n`);
