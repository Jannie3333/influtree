# InfluTree – Instagram Influencer Finder

A Chrome extension that helps you discover similar Instagram creators through social graph analysis.

## Features

- **Profile Analysis** — View followers count, engagement rate, post count, and average views at a glance
- **Similar Creators** — Automatically surfaces related creators from the influencer's social graph
- **Email Detection** — Scans bio links to find contact emails
- **Draft Collaboration Email** — One-click email generator for outreach (product review, sponsored post, brand ambassador, giveaway)
- **Collection & Export** — Save profiles to a list and export as CSV

## Installation

1. Download or clone this repo
2. Open Chrome and go to `chrome://extensions/`
3. Enable **Developer mode** (top right)
4. Click **Load unpacked** and select this folder
5. Navigate to any Instagram profile and click the InfluTree icon

## Usage

1. Open any Instagram creator's profile page
2. Click the InfluTree extension icon to open the side panel
3. View profile stats and scroll down to see similar creators
4. Click **＋ Save** to add to your collection, or **✉️ Draft email** to generate outreach copy
5. Go to **My Collection** to review saved profiles and export as CSV

## Permissions

| Permission | Reason |
|-----------|--------|
| `sidePanel` | Renders the UI in Chrome's side panel |
| `storage` | Saves your collection locally |
| `tabs` | Detects which Instagram profile is open |
| `instagram.com` host | Reads profile data from the page |

## Tech Stack

- Manifest V3 Chrome Extension
- Vanilla JS + CSS (no build step required)
- Instagram internal API (read-only, uses session cookies from your logged-in browser)