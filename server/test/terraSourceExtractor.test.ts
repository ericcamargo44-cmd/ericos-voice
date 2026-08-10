import assert from "node:assert/strict";
import test from "node:test";

import {
  extractTerraWebEvidence,
} from "../src/ai/terra/index.js";

test("Terra source extraction trusts completed web calls and response annotations only", () => {
  const evidence = extractTerraWebEvidence([
    {
      type: "web_search_call",
      status: "completed",
      action: {
        type: "search",
        sources: [
          {
            type: "url",
            url: "https://metadata.example/no-title",
          },
          {
            type: "url",
            title: "Search metadata title",
            url: "https://metadata.example/source#fragment",
          },
          {
            type: "url",
            url: "not a valid URL",
          },
          {
            type: "url",
            url: "http://insecure.example/source",
          },
        ],
      },
    },
    {
      type: "web_search_call",
      status: "failed",
      action: {
        type: "search",
        sources: [{
          type: "url",
          title: "Failed-call source",
          url: "https://failed-call.example/",
        }],
      },
    },
    {
      type: "message",
      content: [
        {
          type: "output_text",
          text: "A prose-only URL https://untrusted.example must not become a source.",
          annotations: [
            {
              type: "url_citation",
              title: "Verified citation",
              url: "https://verified.example/report#section-one",
              start_index: 0,
              end_index: 10,
            },
            {
              type: "url_citation",
              title: "Duplicate citation",
              url: "https://verified.example/report#section-two",
              start_index: 11,
              end_index: 20,
            },
            {
              type: "url_citation",
              title: "Verified metadata citation",
              url: "https://metadata.example/no-title#citation",
            },
            {
              type: "url_citation",
              title: "Unsafe protocol",
              url: "javascript:alert(1)",
            },
            {
              type: "url_citation",
              title: "",
              url: "https://missing-title.example/",
            },
            {
              type: "file_citation",
              filename: "private.txt",
            },
          ],
        },
      ],
    },
  ]);

  assert.equal(evidence.actualWebUsed, true);
  assert.equal(evidence.webSearchAttempted, true);
  assert.equal(evidence.webSearchFailed, true);
  assert.equal(evidence.webToolCallCount, 2);
  assert.deepEqual(evidence.diagnostics, {
    webSearchCallCount: 2,
    completedWebSearchCallCount: 1,
    failedWebSearchCallCount: 1,
    nonCompletedWebSearchCallCount: 1,
    inProgressWebSearchCallCount: 0,
    searchingWebSearchCallCount: 0,
    unknownStatusWebSearchCallCount: 0,
    searchActionCount: 2,
    openPageActionCount: 0,
    findInPageActionCount: 0,
    rawWebSourceCount: 5,
    urlCitationCount: 5,
    verifiedSourceCount: 4,
    rejectedSourceCount: 4,
    duplicateSourceCount: 1,
  });
  assert.deepEqual(evidence.verifiedSources, [
    {
      title: "Verified metadata citation",
      url: "https://metadata.example/no-title",
      domain: "metadata.example",
    },
    {
      title: "Search metadata title",
      url: "https://metadata.example/source",
      domain: "metadata.example",
    },
    {
      title: "Verified citation",
      url: "https://verified.example/report",
      domain: "verified.example",
    },
    {
      title: "missing-title.example",
      url: "https://missing-title.example/",
      domain: "missing-title.example",
    },
  ]);
});

test("Terra source extraction never accepts citations without a completed web call", () => {
  const evidence = extractTerraWebEvidence([
    {
      type: "web_search_call",
      status: "failed",
      action: { type: "search" },
    },
    {
      type: "message",
      content: [
        {
          type: "output_text",
          text: "Fixture claim.",
          annotations: [
            {
              type: "url_citation",
              title: "Unverified after failure",
              url: "https://failed.example/source",
            },
          ],
        },
      ],
    },
  ]);

  assert.equal(evidence.actualWebUsed, false);
  assert.equal(evidence.webSearchAttempted, true);
  assert.equal(evidence.webSearchFailed, true);
  assert.deepEqual(evidence.verifiedSources, []);
  assert.deepEqual(evidence.diagnostics, {
    webSearchCallCount: 1,
    completedWebSearchCallCount: 0,
    failedWebSearchCallCount: 1,
    nonCompletedWebSearchCallCount: 1,
    inProgressWebSearchCallCount: 0,
    searchingWebSearchCallCount: 0,
    unknownStatusWebSearchCallCount: 0,
    searchActionCount: 1,
    openPageActionCount: 0,
    findInPageActionCount: 0,
    rawWebSourceCount: 0,
    urlCitationCount: 1,
    verifiedSourceCount: 0,
    rejectedSourceCount: 1,
    duplicateSourceCount: 0,
  });
});
