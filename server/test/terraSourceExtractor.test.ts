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
  assert.equal(evidence.webSearchFailed, false);
  assert.equal(evidence.webToolCallCount, 2);
  assert.deepEqual(evidence.verifiedSources, [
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
});
