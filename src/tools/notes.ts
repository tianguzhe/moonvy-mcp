import { MISSING_DESIGN_RULE } from "../constants";
import type { Platform } from "../types/style";

/** `when` 匹配返回内容的 JSON 时才附带；省略表示始终需要。 */
interface Note {
  when?: RegExp;
  text: string;
}

/** 仅适用于 CSS 输出的说明。 */
const WEB_NOTES: readonly Note[] = [
  {
    when: /"textStroke":/,
    text: "textStroke is a text outline missing from css because the text or the outline is a gradient: repeat the text in a ::before placed behind it with -webkit-text-stroke (double the width when outside). Use the color for a solid outline; for a gradient one, make the stroke and text transparent, clip the gradient background to text, and add padding of the outline width with an equal negative offset, or the outline is cut off at the box.",
  },
  {
    text: "In compact output every node except the artboard is position: absolute inside its parent (left/top are parent-relative). Where layout is present, build that container with flex instead.",
  },
  {
    when: /"styleRef":/,
    text: "In compact output a node's final CSS is sharedStyles[styleRef] merged with its own css.",
  },
  {
    text: "Show the page at the design width: in a browser, cap it at the artboard width (750px for rpx designs) and center it, so it matches the design 1:1 on a desktop screen and only shrinks on narrower ones. Never scale it with the full window width. Browsers do not support rpx: use 1rpx = min(100vw, 750px) / 750, for example html { font-size: calc(min(100vw, 750px) / 7.5) } with 100rpx = 1rem. Take comparison screenshots at that width. Mini programs use rpx as is.",
  },
  {
    text: "Layout numbers use source px; `units` describes the CSS length conversion. Mobile artboards default to rpx, e.g. a 375px artboard maps onto 750rpx (1px = 2rpx).",
  },
  {
    when: /"borderImage/,
    text: "borderImage carries a gradient stroke and ignores borderRadius; for rounded corners draw the ring with a masked pseudo-element instead.",
  },
  {
    when: /"stroke":/,
    text: "stroke appears when CSS border or outline cannot reproduce the stroke. dash is the real pattern (alternating dash and gap lengths) and cap the line ending: CSS dashed uses its own pattern, so draw an SVG stroke with exactly these values. line: true means the layer is a single straight line along the longer side of its box, not an outlined box.",
  },
  {
    when: /gradient|"lineHeight":"[\d.]+%/,
    text: "Percentage line heights and gradient positions are ratios and are not multiplied by the px/rpx scale.",
  },
];

/** 仅适用于 Android / iOS 输出的说明。 */
const NATIVE_NOTES: readonly Note[] = [
  {
    text: "frame, style and sharedStyles are already in dp (Android) or pt (iOS); use sp for Android font sizes. frame is relative to the parent layer. A node's final style is sharedStyles[styleRef] or its own style.",
  },
  {
    text: "Where layout is present, use Row/Column, HStack/VStack or constraints instead of hard-coding frames.",
  },
  {
    text: "Token lists such as fontSizes, radii and spacing are source px: multiply by units.scale.",
  },
  {
    text: "Colors are #rrggbb or rgba(r, g, b, alpha 0-1). Android ARGB literals put alpha first. fills are ordered bottom to top.",
  },
  {
    when: /"from":/,
    text: "Gradient from/to are unit points of the layer (0,0 top left to 1,1 bottom right), matching SwiftUI startPoint/endPoint; multiply by the size for Compose offsets. For angular gradients from is the center, and position 0 lies toward to, running clockwise. A border color can be a gradient too, in the same form.",
  },
  {
    when: /"letterSpacing":/,
    text: "letterSpacing is an absolute length: divide by fontSize for Android em values. iOS custom fonts need postScriptName.",
  },
  { when: /"borders":/, text: "borders on a text layer outline its glyphs, not its box." },
  { when: /"singleLine":/, text: "singleLine text must not wrap: maxLines = 1 or lineLimit(1)." },
  {
    when: /"hasSlice":/,
    text: "Call moonvy_export_slices with the same platform to get drawable-<density> folders or @2x/@3x files.",
  },
];

/** 随 UI 规格返回的使用说明。 */
const COMMON_NOTES: readonly Note[] = [
  {
    text: "The artboard's height is the designed screen height, for reference only: let the page fill the real screen and scroll instead of fixing it.",
  },
  {
    when: /"component":/,
    text: "codeComponents lists design components that already exist in the project: import and reuse them for layers with that component name instead of rebuilding them. Their inner layers are left out: texts lists the wording inside, variant the chosen properties (such as size or state) to pass as props, and nodeId still opens the layer. For unmappedComponents, look for an existing match and save it with moonvy_map_code.",
  },
  {
    when: /"layout":\{[^}]*"items":/,
    text: "layout with source design is the auto layout set by the designer; without source it is inferred from geometry. items lists children in visual order by 0-based index; a nested object is a wrapper to add yourself; children missing from items are backgrounds filling the container, or layers positioned on their own when source is design. gap is uniform, gaps lists each one, crossGap separates wrapped lines; padding is top, right, bottom, left. A very large gap usually means space-between. sizing tells whether a side hugs its content or fills the parent: do not hard-code that side. A single item with justify center is a button or tag: size it with padding rather than a fixed width so other text lengths fit. No layout means layers overlap or the arrangement is unclear: check the coordinates and screenshot.",
  },
  {
    when: /"styleNames":/,
    text: "styleNames are the designer's names for a style (variable is a design variable). Use the matching entry of codeTokens instead of the raw value; for unmappedTokens, look for an existing theme variable and save it with moonvy_map_code.",
  },
  {
    when: /"childCount":/,
    text: "childCount is the total number of children when some were left out by maxDepth, maxNodes or because the layer is an exportable slice or a system status bar (drawn by the OS, do not build it). Request that layer with nodeId instead of raising the limits; a hasSlice layer usually only needs exporting.",
  },
  {
    text: "tokens.fonts lists every font file the design needs, one per family and weight (postScriptName only when the design provides it). sliceOnly marks a font used only inside exported slices: skip it unless you draw that text in code. Check that the project bundles each of the others; report a missing family or weight under ERROR as a font gap instead of switching to a similar font or a nearby weight.",
  },
  { text: "Prefer the returned exact values over visual guessing." },
  {
    when: /"coordinateSpace":/,
    text: "relativeX/relativeY are relative to the parent layer; `coordinateSpace` tells whether they were already local.",
  },
  { text: "Spacing tokens are inferred from parent padding and positive gaps between siblings." },
  {
    when: /"masksNext":/,
    text: "masksNext marks a mask: its shape and radius clip that many of the visible layers after it in the same children list, and 0 means none. Wrap those layers in a container with the mask's bounds, borderRadius and overflow hidden. Draw a mask itself only when it has a background or fills of its own.",
  },
  {
    when: /"segments":|"paragraphSpacing":/,
    text: "segments carry the style of each text run and override the node's own text style; textDecoration and italic appear only on the runs that have them, lineHeight and letterSpacing only when the runs differ. paragraphSpacing is extra space between paragraphs, which are separated by line breaks in text: render each one as its own block.",
  },
  {
    when: /"hasSlice":/,
    text: "An exported slice already contains the layer's fill, border, shadow and opacity: use either the image or the style, never both. sliceOpacity is the opacity inside the image: apply it only if you draw the layer in code instead. When a parent has opacity below 1, check the exported image first, because it may already include that opacity too.",
  },
  {
    when: /"hasSlice":/,
    text: "Nodes with hasSlice have exportable artwork: use moonvy_export_slices for icons and illustrations, but build plain shapes in code when the style already describes them (solid or gradient fill, radius, no images). Use moonvy_download_asset for snapshots and image fills.",
  },
  {
    when: /"missingImages":/,
    text: "missingImages lists pictures (image:unknown), icons and irregular shapes whose original source is unavailable because they were not marked as slices. snapshotAvailable only means a rendered Moonvy snapshot exists for visual comparison; it does not make the original asset available. Call moonvy_record_missing_images with the project root as workspaceDir, and repeat missingImagesError with every gap at the end of your final reply, so the UI designer can supply them.",
  },
  {
    text: "Icon detection relies on layer names: if the screenshot shows artwork that is neither hasSlice nor listed, pass its layer ID in nodeIds.",
  },
  {
    when: /"transform":\{/,
    text: "transform (rotate, flipH, flipV) is the raw design value and is not applied to the style. rotate is clockwise degrees around the top left corner of the layer, not its center. Exported slices are the exception: they are already in their final orientation, including flips of the layers above, so mirror only their position and never the image.",
  },
  {
    when: /"text":"[^"]*[A-Za-z]/,
    text: "textTransform is the letter case set in the design tool: text is the wording before it is applied. Some designs do not export it, so text can still read Special Gift while the design shows SPECIAL GIFT. Check moonvy_get_screenshot for headings and buttons.",
  },
  {
    when: /"unverifiedDecoration":/,
    text: "unverifiedDecoration marks a text decoration that Sketch designs often report wrongly: it may be a strikethrough (such as an old price) or not exist at all. Draw nothing unless moonvy_get_screenshot shows it.",
  },
  {
    when: /"unverifiedBlur":/,
    text: "unverifiedBlur is a layer blur radius that Sketch designs may report although the layer is sharp. Apply it only if moonvy_get_screenshot shows the layer blurred.",
  },
  {
    when: /"maskImage":/,
    text: "maskImage marks a mask painted by a picture without a source, also listed in missingImages. The clipping outline may be the picture's transparency, which is not in the data: check the screenshot. Unless the clipped layers visibly fill the mask's bounds, draw the mask as a missing placeholder instead of drawing them as full rectangles.",
  },
  {
    when: /"irregularShape":/,
    text: "irregularShape marks a path whose outline is not a rectangle and is not in the data, whatever its layer name says. Its fill, border and effects are withheld on purpose; it is also listed in missingImages with kind shape. If it is a mask, the clipping outline is unknown too.",
  },
  {
    when: /"outlineUnverified":/,
    text: "outlineUnverified (also listed in unverifiedShapes) marks a path whose outline is not in the data: it may be a plain rectangle or any other shape, such as a star. Check the screenshot before drawing it. If the screenshot shows a plain oval, use border-radius 50%, also when it is a mask. If it is any other shape, draw it as a missing placeholder and report its ID with moonvy_record_missing_images (nodeIds).",
  },
  {
    text: "Paths have no geometry: layers without hasSlice named like Path, Shape, Combined Shape, Fill 1, Stroke 1, Oval, 路径, 形状 or 椭圆形 only carry a bounding box with fill or border. Never draw them as rectangles; treat them as missing images. A plain oval is border-radius 50%.",
  },
  {
    when: /"modes":/,
    text: "tokens.variables lists the design variables in use with their value in every mode, such as light and dark. The layers show one mode only: implement the others when the project supports them.",
  },
];

/**
 * 随 UI 规格返回的使用说明，只包含与 `content`（返回内容的 JSON）有关的条目；
 * 全部返回时，说明常常比图层数据还长。
 */
export const notesFor = (platform: Platform, content: string): string[] => [
  MISSING_DESIGN_RULE,
  ...[...(platform === "web" ? WEB_NOTES : NATIVE_NOTES), ...COMMON_NOTES]
    .filter(({ when }) => !when || when.test(content))
    .map(({ text }) => text),
];
