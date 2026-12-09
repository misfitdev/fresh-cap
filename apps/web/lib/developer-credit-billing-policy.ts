export function developerCreditBillingEnabled() {
	return process.env.NEXT_PUBLIC_IS_CAP === "true";
}
