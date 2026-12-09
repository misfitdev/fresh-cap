import { GlassMark, GlassWordmark, useGlassLogoIds } from "./glass-logo";

export const Logo = ({
	className,
	productName,
	showVersion,
	showBeta,
	white,
	hideLogoName,
	viewBoxDimensions = "0 0 120 40",
	style,
}: {
	className?: string;
	productName?: string;
	showVersion?: boolean;
	showBeta?: boolean;
	white?: boolean;
	hideLogoName?: boolean;
	style?: React.CSSProperties;
	viewBoxDimensions?: `${string} ${string} ${string} ${string}`;
}) => {
	const ids = useGlassLogoIds();

	return (
		<div className="flex items-center">
			<svg
				viewBox={productName ? "0 0 40 40" : viewBoxDimensions}
				xmlns="http://www.w3.org/2000/svg"
				preserveAspectRatio="xMidYMid meet"
				fill="none"
				style={style}
				role="img"
				aria-label={productName ?? "Cap Logo"}
				className={className}
			>
				<GlassMark ids={ids} />
				{!hideLogoName && !productName && (
					<GlassWordmark ids={ids} white={white} />
				)}
			</svg>
			{productName && !hideLogoName && (
				<span
					aria-hidden="true"
					className="ml-1.5 whitespace-nowrap text-base font-semibold"
				>
					{productName}
				</span>
			)}
			{showVersion && (
				<span
					className={`text-[10px] font-medium ${
						white ? "text-white" : "text-gray-1"
					}`}
				>
					v{process.env.appVersion}
				</span>
			)}
			{showBeta && (
				<span
					className={`text-[10px] font-medium min-w-[52px] ${
						white ? "text-white" : "text-gray-1"
					}`}
				>
					Beta v{process.env.appVersion}
				</span>
			)}
		</div>
	);
};
