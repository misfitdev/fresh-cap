import { primaryOrganizationId } from "@cap/database/primary-organization";
import type { Metadata } from "next";
import { GeneralPage } from "./GeneralPage";

export const metadata: Metadata = {
	title: "Organization Settings — Fresh Cap",
};

export default async function OrganizationPage() {
	return <GeneralPage primaryOrganization={await primaryOrganizationId()} />;
}
