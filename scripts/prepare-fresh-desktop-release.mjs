import { readFile, writeFile } from "node:fs/promises";

const configPath = "apps/desktop-gpui/tauri.conf.json";
const config = JSON.parse(await readFile(configPath, "utf8"));
config.productName = "Fresh Cap";
config.identifier = "dev.misfitdev.fresh-cap";
delete config.plugins.updater;
delete config.plugins["deep-link"];
config.bundle.createUpdaterArtifacts = false;
await writeFile(configPath, `${JSON.stringify(config, null, "\t")}\n`);
