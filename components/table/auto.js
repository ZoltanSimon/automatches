// Enhances every <table data-dt> on the page with the shared sort/filter UI.
// Loaded once from the layout, before the page's own scripts: module scripts run
// in document order, so the tables are enhanced before a page script reveals
// them, and no half-finished table flashes up. Tables that need JS options are
// created by their page controller instead and marked data-dt-manual.
import { createDataTable } from "./data-table.js";

document.querySelectorAll("table[data-dt]:not([data-dt-manual])").forEach((table) => {
  try {
    createDataTable(table);
  } catch (error) {
    // One broken table must not take the rest of the page down with it.
    console.error("Table enhancement failed", table, error);
  }
});
