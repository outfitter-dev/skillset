---
name: Skillset collection directory
description: A compact, paper-like index for inspecting a skill release before connecting.
colors:
  paper: "#fbfaf5"
  ink: "#22271f"
  muted: "#545c50"
  rule: "#c9ccbf"
  inset: "#efeee6"
  accent: "#a63b13"
  paper-dark: "#191d18"
  ink-dark: "#f5f4eb"
  muted-dark: "#bcc4b8"
  rule-dark: "#464d43"
  inset-dark: "#252b23"
  accent-dark: "#ff9b70"
typography:
  title:
    fontFamily: "Georgia, serif"
    fontSize: "3.25rem"
    fontWeight: 400
    lineHeight: 1.12
    letterSpacing: "-0.03em"
  body:
    fontFamily: "system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.55
  data:
    fontFamily: "ui-monospace, monospace"
    fontSize: "0.875rem"
    lineHeight: 1.5
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "40px"
  touch: "44px"
components:
  directory-entry:
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    padding: "{spacing.lg} 0 {spacing.md}"
  endpoint:
    backgroundColor: "{colors.inset}"
    textColor: "{colors.ink}"
    typography: "{typography.data}"
    padding: "{spacing.md}"
---

# Skillset collection directory

## Overview

Use the reading order of an index. A small stack of sheets identifies Skillset. The owner and repository form a single title with a version link to the release record. Thin rules separate entries and the connection column sits beside the directory.

## Colors

Use ink on paper for the primary text. Reserve the clay accent for the mark, slash, actions and focus outlines. The dark palette follows the reader’s preference. Keep file metadata legible in the muted tone.

## Typography

The title scales from 2rem to 3.25rem. Use 1.25rem section headings, 1.125rem entry headings and the body face for descriptions. Limit monospace to addresses, versions, paths and commits. Use local font families so an offline visit makes no extra requests.

## Layout

Center the directory in 68rem. Keep descriptions within 70ch. At 52rem and narrower, stack connection steps after the directory and keep a shortcut to them at the top.

## Components

A directory entry pairs the name and full description with a native file disclosure. A selectable endpoint and ordered steps describe connection. A release record shows the complete commit. Give links and summaries at least 44px of height. Give keyboard focus a 3px outline with a 4px gap. Let all labels and addresses wrap without truncating them.
