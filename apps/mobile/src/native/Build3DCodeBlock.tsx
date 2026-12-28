import {
  extractCadScriptMetadata,
  parsePartialBuild3DSpec,
  validateBuild3DSpec,
  type Build3DSpec,
} from "@t3tools/shared/build3d";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { SvgXml } from "react-native-svg";

import { copyTextWithHaptic } from "../lib/copyTextWithHaptic";
import { themeColorWithAlpha } from "../lib/mobileTheme";
import { CodeBlockFrame, CodeBlockHeaderButton } from "./CodeBlockFrame";
import type { NativeMarkdownTextStyle } from "./SelectableMarkdownText.types";

type PreviewAngle = "iso" | "front" | "side" | "top";

const ANGLES: ReadonlyArray<{
  readonly id: PreviewAngle;
  readonly yaw: number;
  readonly pitch: number;
}> = [
  { id: "iso", yaw: -0.62, pitch: 0.44 },
  { id: "front", yaw: 0, pitch: 0.08 },
  { id: "side", yaw: Math.PI / 2, pitch: 0.08 },
  { id: "top", yaw: 0, pitch: Math.PI / 2 - 0.05 },
];

function shadeHex(hex: string, factor: number): string {
  const clean = hex.replace(/^#/, "");
  if (clean.length !== 6) return hex;
  const num = Number.parseInt(clean, 16);
  if (!Number.isFinite(num)) return hex;
  const r = Math.min(255, Math.max(0, Math.round(((num >> 16) & 0xff) * factor)));
  const g = Math.min(255, Math.max(0, Math.round(((num >> 8) & 0xff) * factor)));
  const b = Math.min(255, Math.max(0, Math.round((num & 0xff) * factor)));
  return `rgb(${r},${g},${b})`;
}

function projectPoint(
  p: readonly [number, number, number],
  cx: number,
  cy: number,
  cz: number,
  yaw: number,
  pitch: number,
  scale: number,
  width: number,
  height: number,
): readonly [number, number, number] {
  const x0 = p[0] - cx;
  const y0 = p[1] - cy;
  const z0 = p[2] - cz;
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);
  const x1 = x0 * cosY - z0 * sinY;
  const z1 = x0 * sinY + z0 * cosY;
  const y2 = y0 * cosP - z1 * sinP;
  const z2 = y0 * sinP + z1 * cosP;
  return [width * 0.5 + x1 * scale, height * 0.54 - y2 * scale, z2];
}

function renderSpecPreviewSvg(
  spec: Build3DSpec,
  angle: PreviewAngle,
  bgColor: string,
  gridColor: string,
): {
  readonly xml: string;
  readonly widthMm: number;
  readonly depthMm: number;
  readonly heightMm: number;
} {
  const W = 340;
  const H = 210;
  const view = ANGLES.find((a) => a.id === angle) ?? ANGLES[0]!;

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (const part of spec.parts) {
    const [w, h, d] = part.size;
    const [px, py, pz] = part.position;
    minX = Math.min(minX, px - w / 2);
    maxX = Math.max(maxX, px + w / 2);
    minY = Math.min(minY, py - h / 2);
    maxY = Math.max(maxY, py + h / 2);
    minZ = Math.min(minZ, pz - d / 2);
    maxZ = Math.max(maxZ, pz + d / 2);
  }
  if (!Number.isFinite(minX)) {
    minX = -25;
    maxX = 25;
    minY = 0;
    maxY = 50;
    minZ = -25;
    maxZ = 25;
  }

  const widthMm = Math.max(1, maxX - minX);
  const heightMm = Math.max(1, maxY - minY);
  const depthMm = Math.max(1, maxZ - minZ);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;
  const span = Math.max(widthMm, heightMm, depthMm, 20) * 1.45;
  const scale = (Math.min(W, H) * 0.8) / span;

  // Subtle ground grid on y = minY
  const gridLines: string[] = [];
  const step = Math.max(10, Math.pow(10, Math.floor(Math.log10(span / 4))));
  const half = Math.ceil((span * 0.65) / step) * step;
  for (let g = -half; g <= half; g += step) {
    const p1 = projectPoint(
      [cx + g, minY, cz - half],
      cx,
      cy,
      cz,
      view.yaw,
      view.pitch,
      scale,
      W,
      H,
    );
    const p2 = projectPoint(
      [cx + g, minY, cz + half],
      cx,
      cy,
      cz,
      view.yaw,
      view.pitch,
      scale,
      W,
      H,
    );
    gridLines.push(
      `<line x1="${p1[0].toFixed(1)}" y1="${p1[1].toFixed(1)}" x2="${p2[0].toFixed(1)}" y2="${p2[1].toFixed(1)}" stroke="${gridColor}" stroke-width="0.7"/>`,
    );
    const p3 = projectPoint(
      [cx - half, minY, cz + g],
      cx,
      cy,
      cz,
      view.yaw,
      view.pitch,
      scale,
      W,
      H,
    );
    const p4 = projectPoint(
      [cx + half, minY, cz + g],
      cx,
      cy,
      cz,
      view.yaw,
      view.pitch,
      scale,
      W,
      H,
    );
    gridLines.push(
      `<line x1="${p3[0].toFixed(1)}" y1="${p3[1].toFixed(1)}" x2="${p4[0].toFixed(1)}" y2="${p4[1].toFixed(1)}" stroke="${gridColor}" stroke-width="0.7"/>`,
    );
  }

  const faces: Array<{ readonly depth: number; readonly svg: string }> = [];
  const boxFaces: ReadonlyArray<{
    readonly idx: readonly [number, number, number, number];
    readonly shade: number;
  }> = [
    { idx: [4, 5, 6, 7], shade: 1.02 },
    { idx: [1, 0, 3, 2], shade: 0.72 },
    { idx: [3, 2, 6, 7], shade: 1.12 },
    { idx: [0, 1, 5, 4], shade: 0.56 },
    { idx: [5, 1, 2, 6], shade: 0.88 },
    { idx: [0, 4, 7, 3], shade: 0.78 },
  ];

  for (const part of spec.parts) {
    const [w, h, d] = part.size;
    const [px, py, pz] = part.position;
    const hw = w / 2;
    const hh = h / 2;
    const hd = d / 2;
    const opacity = part.material === "glass" ? 0.45 : (part.opacity ?? 1);
    const corners: ReadonlyArray<readonly [number, number, number]> = [
      [px - hw, py - hh, pz - hd],
      [px + hw, py - hh, pz - hd],
      [px + hw, py + hh, pz - hd],
      [px - hw, py + hh, pz - hd],
      [px - hw, py - hh, pz + hd],
      [px + hw, py - hh, pz + hd],
      [px + hw, py + hh, pz + hd],
      [px - hw, py + hh, pz + hd],
    ];
    const proj = corners.map((c) => projectPoint(c, cx, cy, cz, view.yaw, view.pitch, scale, W, H));
    for (const face of boxFaces) {
      const pts = face.idx.map((i) => proj[i]!);
      const ax = pts[1]![0] - pts[0]![0];
      const ay = pts[1]![1] - pts[0]![1];
      const bx = pts[2]![0] - pts[0]![0];
      const by = pts[2]![1] - pts[0]![1];
      // Backface cull in screen space
      if (ax * by - ay * bx > 0) continue;
      const depth = (pts[0]![2] + pts[1]![2] + pts[2]![2] + pts[3]![2]) * 0.25;
      const fill = shadeHex(part.color, face.shade);
      const ptsAttr = pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
      faces.push({
        depth,
        svg: `<polygon points="${ptsAttr}" fill="${fill}" fill-opacity="${opacity.toFixed(2)}" stroke="rgba(15,23,42,0.34)" stroke-width="0.6" stroke-linejoin="round"/>`,
      });
    }
  }

  faces.sort((a, b) => a.depth - b.depth);
  const xml = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="${W}" height="${H}" rx="8" fill="${bgColor}"/>`,
    ...gridLines,
    ...faces.map((f) => f.svg),
    `</svg>`,
  ].join("");

  return { xml, widthMm, depthMm, heightMm };
}

function extractCadPartsSummary(
  code: string,
): ReadonlyArray<{ readonly key: string; readonly name: string; readonly color: string }> {
  const results: Array<{ readonly key: string; readonly name: string; readonly color: string }> =
    [];
  const seen = new Set<string>();
  const regex = /cad\.part\([^,]+,\s*\{([^}]{1,420})\}/g;
  for (const match of code.matchAll(regex)) {
    const body = match[1] ?? "";
    const idMatch = /id\s*:\s*["'`]([^"'`]+)["'`]/.exec(body);
    const nameMatch = /name\s*:\s*["'`]([^"'`]+)["'`]/.exec(body);
    const colorMatch = /color\s*:\s*["'`]([^"'`]+)["'`]/.exec(body);
    if (nameMatch?.[1]) {
      const baseKey = idMatch?.[1] ?? nameMatch[1];
      let uniqueKey = baseKey;
      let suffix = 2;
      while (seen.has(uniqueKey)) {
        uniqueKey = `${baseKey}-${suffix}`;
        suffix += 1;
      }
      seen.add(uniqueKey);
      results.push({
        key: uniqueKey,
        name: nameMatch[1],
        color: colorMatch?.[1] ?? "#64748b",
      });
    }
    if (results.length >= 8) break;
  }
  return results;
}

type Build3DCodeBlockProps = {
  readonly code: string;
  readonly language: string;
  readonly textStyle: NativeMarkdownTextStyle;
};

/** Interactive 3D Build preview card for ```t3-3d```, ```3d-build```, and ```t3-cad``` fences on mobile. */
export function Build3DCodeBlock(props: Build3DCodeBlockProps) {
  const { code, language, textStyle } = props;
  const gt = useGT();
  const [showCode, setShowCode] = useState(false);
  const [angle, setAngle] = useState<PreviewAngle>("iso");

  const isCad = language === "t3-cad";
  const cadMeta = useMemo(() => (isCad ? extractCadScriptMetadata(code) : null), [isCad, code]);
  const cadParts = useMemo(() => (isCad ? extractCadPartsSummary(code) : []), [isCad, code]);
  const spec = useMemo(() => (isCad ? null : parsePartialBuild3DSpec(code)), [isCad, code]);
  const validation = useMemo(() => (spec ? validateBuild3DSpec(spec) : null), [spec]);

  const secondaryColor = themeColorWithAlpha(textStyle.codeColor, 0.65);
  const chipBg = themeColorWithAlpha(textStyle.color, 0.07);
  const chipBorder = themeColorWithAlpha(textStyle.color, 0.16);
  const gridColor = themeColorWithAlpha(textStyle.color, 0.09);
  const previewBg = themeColorWithAlpha(textStyle.color, 0.03);
  const codeFontSize = textStyle.fontSize * 0.9;

  const preview = useMemo(
    () => (spec ? renderSpecPreviewSvg(spec, angle, previewBg, gridColor) : null),
    [spec, angle, previewBg, gridColor],
  );

  const angleLabels: Record<PreviewAngle, string> = {
    iso: gt`Iso`,
    front: gt`Front`,
    side: gt`Side`,
    top: gt`Top`,
  };

  const title = cadMeta?.title ?? spec?.title ?? gt`3D Build`;
  const summary = cadMeta?.summary ?? spec?.summary ?? null;
  const issueCount = validation ? validation.diagnostics.length : 0;

  return (
    <CodeBlockFrame
      label={isCad ? gt`3D Build · Manifold CAD` : gt`3D Build`}
      textStyle={textStyle}
      actions={
        <>
          <CodeBlockHeaderButton
            icon={showCode ? "cube" : "chevron.left.forwardslash.chevron.right"}
            label={showCode ? gt`Show 3D preview` : gt`Show code`}
            textStyle={textStyle}
            onPress={() => setShowCode((value) => !value)}
          />
          <CodeBlockHeaderButton
            icon="doc.on.doc"
            label={gt`Copy code`}
            textStyle={textStyle}
            onPress={() => copyTextWithHaptic(code)}
          />
        </>
      }
    >
      <View style={styles.content}>
        {showCode ? (
          <Text
            selectable
            style={{
              color: textStyle.codeColor,
              fontFamily: textStyle.monoFontFamily,
              fontSize: codeFontSize,
              lineHeight: codeFontSize * 1.45,
            }}
          >
            {code}
          </Text>
        ) : (
          <View style={styles.cardBody}>
            <View style={styles.titleRow}>
              <Text
                style={[
                  styles.title,
                  { color: textStyle.strongColor, fontSize: textStyle.fontSize },
                ]}
                numberOfLines={1}
              >
                {title}
              </Text>
              {isCad ? (
                <View style={[styles.badge, { backgroundColor: chipBg, borderColor: chipBorder }]}>
                  <Text style={[styles.badgeText, { color: textStyle.linkColor }]}>
                    {gt`${{ count: cadMeta?.approxPartCount ?? cadParts.length }} parts`}
                  </Text>
                </View>
              ) : validation ? (
                <View style={[styles.badge, { backgroundColor: chipBg, borderColor: chipBorder }]}>
                  <Text style={[styles.badgeText, { color: secondaryColor }]}>
                    {issueCount === 0 ? gt`DFM OK` : gt`${{ count: issueCount }} checks`}
                  </Text>
                </View>
              ) : null}
            </View>

            {summary ? (
              <Text
                style={[
                  styles.summary,
                  { color: secondaryColor, fontSize: textStyle.fontSize * 0.85 },
                ]}
              >
                {summary}
              </Text>
            ) : null}

            {preview && spec ? (
              <>
                <View style={[styles.svgBox, { borderColor: chipBorder }]}>
                  <SvgXml xml={preview.xml} width="100%" height={190} />
                </View>
                <View style={styles.controlsRow}>
                  <View style={styles.angleRow}>
                    {ANGLES.map((item) => {
                      const active = item.id === angle;
                      return (
                        <Pressable
                          key={item.id}
                          accessibilityRole="button"
                          onPress={() => {
                            void Haptics.selectionAsync();
                            setAngle(item.id);
                          }}
                          style={[
                            styles.anglePill,
                            {
                              backgroundColor: active ? textStyle.linkColor : chipBg,
                              borderColor: active ? textStyle.linkColor : chipBorder,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.angleText,
                              { color: active ? "#ffffff" : textStyle.color },
                            ]}
                          >
                            {angleLabels[item.id]}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                  <Text
                    style={[
                      styles.dims,
                      { color: secondaryColor, fontFamily: textStyle.monoFontFamily },
                    ]}
                  >
                    {gt`${{ width: Math.round(preview.widthMm) }}×${{ depth: Math.round(preview.depthMm) }}×${{ height: Math.round(preview.heightMm) }} mm`}
                  </Text>
                </View>
                <View style={styles.partsWrap}>
                  {spec.parts.slice(0, 6).map((part) => (
                    <View
                      key={part.id}
                      style={[
                        styles.partChip,
                        { backgroundColor: chipBg, borderColor: chipBorder },
                      ]}
                    >
                      <View style={[styles.swatch, { backgroundColor: part.color }]} />
                      <Text style={[styles.partName, { color: textStyle.color }]} numberOfLines={1}>
                        {part.name}
                      </Text>
                    </View>
                  ))}
                  {spec.parts.length > 6 ? (
                    <Text style={[styles.moreText, { color: secondaryColor }]}>
                      {gt`+${{ count: spec.parts.length - 6 }} more`}
                    </Text>
                  ) : null}
                </View>
              </>
            ) : isCad ? (
              <>
                {cadParts.length > 0 ? (
                  <View style={styles.partsWrap}>
                    {cadParts.map((part) => (
                      <View
                        key={part.key}
                        style={[
                          styles.partChip,
                          { backgroundColor: chipBg, borderColor: chipBorder },
                        ]}
                      >
                        <View style={[styles.swatch, { backgroundColor: part.color }]} />
                        <Text
                          style={[styles.partName, { color: textStyle.color }]}
                          numberOfLines={1}
                        >
                          {part.name}
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : null}
                <Text
                  style={[
                    styles.cadHint,
                    { color: secondaryColor, fontSize: textStyle.fontSize * 0.8 },
                  ]}
                >
                  {gt`Parametric Manifold/OpenCASCADE CAD script. Open this thread on T3 Code web or desktop for full 3D path-traced studio, STEP, and G-Code export.`}
                </Text>
              </>
            ) : null}
          </View>
        )}
      </View>
    </CodeBlockFrame>
  );
}

const styles = StyleSheet.create({
  content: { padding: 12 },
  cardBody: { gap: 8 },
  titleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  title: { fontWeight: "600", flexShrink: 1 },
  badge: {
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  badgeText: { fontSize: 11, fontWeight: "600" },
  summary: { lineHeight: 18 },
  svgBox: { borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  controlsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
  },
  angleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  anglePill: {
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  angleText: { fontSize: 11, fontWeight: "600" },
  dims: { fontSize: 11 },
  partsWrap: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  partChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 7,
    paddingVertical: 3,
    maxWidth: 160,
  },
  swatch: { width: 8, height: 8, borderRadius: 4 },
  partName: { fontSize: 11, flexShrink: 1 },
  moreText: { fontSize: 11 },
  cadHint: { lineHeight: 17 },
});
