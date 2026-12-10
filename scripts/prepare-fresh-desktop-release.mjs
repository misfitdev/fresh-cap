import { readFile, writeFile } from "node:fs/promises";

const version = process.argv[2];
if (
	!/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(version ?? "")
) {
	throw new Error("Provide a Fresh Cap release version such as 0.1.0.");
}

const manifestPath = "apps/desktop-gpui/Cargo.toml";
const manifest = await readFile(manifestPath, "utf8");
await writeFile(
	manifestPath,
	manifest.replace(/^version = ".*"$/m, `version = "${version}"`),
);

const configPath = "apps/desktop-gpui/tauri.conf.json";
const config = JSON.parse(await readFile(configPath, "utf8"));
config.productName = "Fresh Cap";
config.identifier = "dev.misfitdev.fresh-cap";
delete config.plugins.updater;
delete config.plugins["deep-link"];
config.bundle.createUpdaterArtifacts = false;
await writeFile(configPath, `${JSON.stringify(config, null, "\t")}\n`);
