import type { Config } from "drizzle-kit";

const URL = process.env.DATABASE_URL;

if (!URL) throw new Error("DATABASE_URL must be set!");
if (!URL?.startsWith("mysql://"))
	throw new Error(
		"DATABASE_URL must be a 'mysql://' URI. Drizzle Kit doesn't support the fetch adapter!",
	);

export default {
	schema: "./fresh-schema.ts",
	out: "./fresh-migrations",
	dialect: "mysql",
	dbCredentials: { url: URL },
	casing: "snake_case",
	tablesFilter: ["fresh_*"],
	migrations: { table: "__fresh_migrations" },
} satisfies Config;
