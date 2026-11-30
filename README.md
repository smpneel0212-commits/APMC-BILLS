# APMC Billing Portal — Sedam, Karnataka

A clean, responsive, pure client-side web application (`index.html`, `style.css`, `script.js`) for agricultural commodity billing under **two APMC firms** in Sedam, Karnataka.

## Live App (GitHub Pages)

- **Repository:** https://github.com/smpneel0212-commits/APMC-BILLS
- **Live GitHub Pages URL:** https://smpneel0212-commits.github.io/APMC-BILLS/

## Features

1. **Dual-Firm Support & Settings**
   - Instant top-bar Firm Switcher between **M/S. M.C. PATIL TRADERS** and **M/S. PATIL & COMPANY**.
   - Editable Firm Settings modal (Shop No., Address, GSTIN, State Code, Cell/Phone, Bank Details, and per-firm/per-type bill counters) persisted in `localStorage`.
   - Separate auto-incrementing Bill Numbers per Firm and per Bill Type (`Tax-Paid` and `Unpaid`).

2. **Tax-Paid Bill (Trader-to-Trader Resale)**
   - Buyer (`M/s.`, Place, GSTIN, optional Sales Through Broker), dynamic commodity line items (`Sl.No.`, `Name of the Commodity`, `Bags`, `Net Qty (Qntl)`, `Rate per Qntl`, `Value of Goods`), Charges & **Less / Discount** (in `₹` amount or `%` percentage), Grand Total, Indian Rupees-in-words, Bank Details, Terms & Conditions (`E. & O.E.`), and Signatures (streamlined without transport or lorry details).

3. **Unpaid Bill (Farmer Produce Sale)**
   - Streamlined layout without transport/lorry or lorry freight sections.
   - Farmer-wise breakdown (`Farmer Name` column supporting multiple farmers' lots on one bill).
   - Mandatory APMC calculations on Value of Goods + optional **Less / Discount** (`₹` or `%`):
     - **APMC Trader Commission (2.00%)** = `Subtotal × 0.02`
     - **APMC Tax / Market Fee (0.60%)** = `Subtotal × 0.006`
     - `Grand Total = Value of Goods + 2.00% Commission + 0.60% APMC Tax + Optional Additions − Less/Discount`

4. **GTCO Stock Tracker Integration (`gtco_stock_tracker_v6`)**
   - Syncs live with [GTCO Stock Tracker](https://smpneel0212-commits.github.io/GTCO-STOCK-TRACKEr/) via shared `smpneel0212-commits.github.io` domain `localStorage` (plus cross-tab `storage` listener).
   - **Select from GTCO Stock Tracker** modal lets you filter by shop/status and click any stock lot to auto-fill **Farmer Name**, **Product / Commodity**, **Bags**, and **Net Qty (Qntl)**, while keeping manual input fields 100% editable.

5. **Ledger, Reporting & A4 Printing**
   - Live KPI cards (Total Bills, Tax-Paid Sales, Unpaid Sales, 2.00% Trader Commission Earned, 0.60% APMC Tax Payable).
   - Filter by Firm, Bill Type, Date Range, and Search (Bill No., Buyer, Farmer, Commodity).
   - Dedicated `@media print` A4 invoice preview and PDF export (`window.print()`).
   - Filtered CSV ledger export and full JSON Backup / Restore.

## Local Usage

Open `index.html` directly in any modern browser or serve via any static file server. No build tools or backend required.
