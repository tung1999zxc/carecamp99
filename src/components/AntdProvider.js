"use client";

import { AntdRegistry } from "@ant-design/nextjs-registry";
import { ConfigProvider } from "antd";

/**
 * Theme Ant Design: nền trắng, màu chủ đạo cam (nút cam chữ trắng).
 */
const theme = {
  token: {
    colorPrimary: "#f97316",
    colorInfo: "#f97316",
    colorLink: "#f97316",
    colorTextBase: "#1c1e21",
    colorBgContainer: "#ffffff",
    colorBgElevated: "#ffffff",
    colorBgLayout: "#f0f2f5",
    colorText: "#1c1e21",
    colorTextSecondary: "#606770",
    colorTextTertiary: "#8c939d",
    colorTextPlaceholder: "#8c939d",
    colorBorder: "#ccd0d5",
    colorBorderSecondary: "#e4e6eb",
    colorFillSecondary: "#f0f2f5",
    colorFillTertiary: "#fafbfc",
    borderRadius: 8,
    fontSize: 14,
    controlOutline: "rgba(249, 115, 22, 0.25)",
  },
  components: {
    Button: {
      colorPrimary: "#f97316",
      colorTextLightSolid: "#ffffff",
      primaryShadow: "0 2px 6px rgba(234, 88, 12, 0.28)",
      defaultBg: "#ffffff",
      defaultColor: "#1c1e21",
      defaultBorderColor: "#ccd0d5",
      defaultShadow: "none",
      dangerColor: "#fa383e",
      borderRadius: 8,
    },
    Input: {
      colorBgContainer: "#ffffff",
      activeBorderColor: "#f97316",
      hoverBorderColor: "#f97316",
      colorText: "#1c1e21",
    },
    InputNumber: {
      colorBgContainer: "#ffffff",
      activeBorderColor: "#f97316",
      colorText: "#1c1e21",
    },
    Table: {
      headerBg: "#f5f6f7",
      headerColor: "#606770",
      bodyBg: "#ffffff",
      rowHoverBg: "#fafbfc",
      borderColor: "#dddfe2",
      colorText: "#1c1e21",
    },
    Segmented: {
      itemSelectedBg: "#ffffff",
      itemSelectedColor: "#f97316",
      trackBg: "#e4e6eb",
      itemColor: "#606770",
    },
    Switch: {
      colorPrimary: "#f97316",
      colorPrimaryHover: "#fb923c",
    },
    Tag: {
      defaultBg: "#f0f2f5",
      defaultColor: "#606770",
    },
    Tooltip: {
      colorBgSpotlight: "#1c1e21",
      colorTextLightSolid: "#ffffff",
    },
  },
};

export default function AntdProvider({ children }) {
  return (
    <AntdRegistry>
      <ConfigProvider theme={theme}>{children}</ConfigProvider>
    </AntdRegistry>
  );
}
