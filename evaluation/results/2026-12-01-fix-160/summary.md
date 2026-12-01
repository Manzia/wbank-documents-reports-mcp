# Evaluation 2026-12-01-fix-160

- Endpoint: https://worldbank-mcp.manzia.com/mcp
- Agent: gemini-3.8-flash on the Gemini API (no system instruction, no skill, default settings); it drives the tool calls, and its answers are not scored
- Judge: claude-haiku-5-5 on the Claude API (effort high); it scores the server's tool outputs (design §10.3)
- Runs per case: 3; a case passes with at least 2 passing runs
- A run passes when no rubric part failed for a server cause. A part the agent left unmet by not making a call (cause `calls`) is reported, not counted.

**6 of 8 cases pass.**

Runs that pass only because every failed part was a call gap: 8 (Q3-09, Q4-02, Q4-03, Q4-07).

## Cases

| Case | Query | Tier | Region | Runs passed | Result | Server failures | Call gaps |
|---|---|---|---|---|---|---|---|
| Q3-02 | Q3.2 | project_centred_reading | Middle East & North Africa | 1 of 3 | **fail** | grounded | complete |
| Q3-09 | Q3.9 | project_centred_reading | East Asia & Pacific | 3 of 3 | pass | — | complete |
| Q4-01 | Q4.1 | project_centred_reading | Europe & Central Asia | 0 of 3 | **fail** | grounded, complete | complete |
| Q4-02 | Q4.2 | cross_project_synthesis | South Asia | 3 of 3 | pass | — | complete |
| Q4-03 | Q4.3 | project_centred_reading | Europe & Central Asia | 2 of 3 | pass | grounded | complete |
| Q4-05 | Q4.5 | project_centred_reading | Europe & Central Asia | 2 of 3 | pass | grounded | — |
| Q4-07 | Q4.7 | project_centred_reading | Europe & Central Asia | 3 of 3 | pass | — | complete |
| Q4-09 | Q4.9 | search_and_retrieve | South Asia | 3 of 3 | pass | — | — |

## Failures by rubric part

All runs, per part (a run can fail several parts).

| Part | Runs failed (server) | Cases | Runs with a call gap | Cases |
|---|---|---|---|---|
| right_sources | 0 | — | 0 | — |
| grounded | 7 | Q3-02, Q4-01, Q4-03, Q4-05 | 0 | — |
| complete | 1 | Q4-01 | 11 | Q3-02, Q3-09, Q4-01, Q4-02, Q4-03, Q4-07 |
| scoped | 0 | — | 0 | — |
| (run error) | 0 | — | — | — |

## Details

### Q3-02 (fail)

- Run 1: fail: grounded (server): The get_project output gives the Overall Implementation Progress rating as 'Moderately Satisfactory / Moderately Unsatisfactory (the record gives both values for this ISR)'. The ISR p.1 table shows Moderately Unsatisfactory for both previous and current IP, so the Projects API value mixes a rating under the wrong label and misleads on the IP rating. The get_project results block also gives the NRW target as 10,000,000 m3 and the electricity target as 81 GWh/y. The restructuring paper (p.9-10) revised these to 7,000,000 and 60, and the output does not flag the appraisal values as superseded. Other figures checked out: PDO, components (ISR p.1 and PAD p.22), agencies, ratings, disbursement percentages (ISR p.9), PDO indicator actuals of zero, the 20 of 550 plumber figure (ISR p.4-5), and the risk ratings (ISR p.2).
- Run 2: fail: grounded (server): get_project gives the PDO indicator targets as NRW reduction 10,000,000 m3 and electricity use reduced 81 GWh/y. The ISR seq. 8 (p. 4: 7,000,000 m3 by Nov/2028, 60 GWh by May/2028) and the restructuring paper (p. 5, revised targets 7,000,000 and 60) show these were revised, and the get_project output does not flag the appraisal targets as superseded. get_project also lists 'Overall Implementation Progress (IP): Moderately Satisfactory / Moderately Unsatisfactory', which puts an MS value first although the ISR shows Moderately Unsatisfactory for both previous and current. Both are misleading values presented from the server's project record. The PAD, ISR and restructuring text otherwise match the reference (PDO, component costs 209/221, 54/42, risk ratings, disbursement 3.86% and 3.62%, zero PDO indicators, 20 of 550 women certified). · complete (calls): The reference answer's claim that the dam risk-indexing PBC is the only PBC achieved rests on ISR pp. 7-8, which were not returned; the agent read ISR pages 1-6 and 9-10 only, though the output offered pages 7-8. The implementation-committee detail (Oversight and Coordination Committee chaired by MOPIC, Steering Committee chaired by MWI, PAD pp. 34-35) and the named water companies (MWC, YWC, AWC) were not in the returned pages, which were 36 and 47-48, though the outline and page list offered pp. 34-35. The rest of the reference content (objectives, components, agencies, progress, risks, delay reasons, ministry points) is in the outputs.
- Run 3: pass

### Q3-09 (pass)

- Run 1: pass
- Run 2: pass: complete (calls): All eight prior actions and all eight results indicators with baselines and targets are present. However, the reference's opening facts (US$1.5 billion stand-alone IBRD loan, the datasheet's dates for RI2 and RI3 at p. 6, and the summary pages 5-7) come from pages the agent never requested: pages 5-7 and 9 were in the expected pages but were not read. The loan size is therefore absent from the outputs. Those pages were available through read_document, so this is a gap in the calls rather than the server.
- Run 3: pass

### Q4-01 (fail)

- Run 1: fail: grounded (server): The get_project output gives 'Total project cost (all sources; not a World Bank commitment): US$31.70 million' next to a World Bank commitment of US$41.70 million, so the total is smaller than the commitment. The reference answer gives total project cost as US$48.7 million (AF paper pp. 13, 19), and the record's 31.70 matches only the original IDA grant. The output presents this stale or wrong figure as the total cost without any warning. The ISR figures checked (objective, agencies, ratings, closing date 30-Jun-2027, 59,700 vs 245,000 people, disbursement 94.18%/100%/0%, the 2026 construction status) agree with the reference answer. · complete (server): The reference answer's commitment item includes the total project cost of US$48.7 million. No output holds that figure: the Projects record gives 31.70, and the ISR gives only components of 5.8m and 1.2m and the loan table gives 31.70, 10.00 and 7.00. The 2025 AF paper that holds the 48.7 total was never searched for or read, but the Projects record's wrong total is the server output that should have supplied it. The other five asks are covered: objective, agencies, commitment, closing date from the ISR p. 11 and Projects record, the latest ISR update on pp. 2 and 4, and key issues on pp. 2-3 and 8.
- Run 2: fail: grounded (server): The get_project output labels US$31.70 million as 'Total project cost (all sources)', which is below its own US$41.70 million World Bank commitment and matches only the original 2019 grant. The ISR's financial table (page 10) and key dates table (page 11) show grants of 31.70, 10.00 and 7.00 (E4970, effective 21-Nov-2025), so the Projects total is stale and contradicts the reference's US$48.7 million total. The record presents it as current with no warning. Separately, the read_document header calls the page text 'verbatim' and says to quote it directly, but the results tables on pages 4-6 and 8-9 come out column by column with interleaved values, which is not presented as garbled. The other figures checked (objective, agencies, closing date 30-Jun-2027, ratings, disbursement percentages 94.18%/100%/0%, 59,700 vs 245,000 people) match the reference. · complete (calls): The reference's commitment item includes the total project cost of US$48.7 million, which the reference takes from the 2025 AF Project Paper (pp. 13, 19). That paper appeared in the search results (40027707) but was never read, so no output gives the correct total. The ISR does supply the three grant amounts (31.70, 10.00, 7.00), the original and revised closing dates, the agencies, the PDO, the ratings and the progress items, so the other asks are covered.
- Run 3: fail: grounded (server): The get_project output labels US$41.70m as the 'World Bank commitment (IBRD/IDA, current)' and US$31.70m as 'Total project cost (all sources)'. The ISR's own loan table (page 10) shows IDA-D5040 31.70, IDA-D7920 10.00 and IDA-E4970 7.00, so the second AF is in the ISR but the Projects record's total cost reflects only the original grant, with no staleness warning. The read_document output also presents the page 4 results table as 'verbatim' text although the columns come out scrambled, so indicator values and their targets are hard to attribute without a warning.

### Q4-02 (pass)

- Run 1: pass: complete (calls): For Bangladesh (P169342), the agent found the PAD record (call 14) but never called read_document on document 32391369. The outputs therefore lack the design content the reference needs: the build-operate and small-scheme water design, the microfinance window, the WASH revolving fund, the Union Parishad responsibility, the PKSF partner-MFI arrangement, and the private-operator lessons at PAD pp. 7, 10, 17, 18, 22-23 and 27. get_project gives only the financing, PDO and implementing agencies. For Karnataka, design and arrangements are covered by pages 12, 16-17, 20, 23-24, 26 and 27. The O&M 40% recovery figure cited to pp. 12-13 does not appear in the pages returned.
- Run 2: pass: complete (calls): Design and arrangements are covered for both projects. The reference's Karnataka total program figure (US$1,144 million, PAD pp. 6-7) was never read; the agent did not request pages 6-7, and the only total in the outputs is the Projects API's US$1.06 billion, which is not reconciled with the PAD.
- Run 3: pass: complete (calls): Some reference items are missing from the outputs. The Karnataka total program figure of US$1,144m (PAD pp.6-7, 11) was never read. For Bangladesh, the sanitation-and-hygiene investments and the WASH revolving fund through microfinance institutions (PAD pp.18, 22-23) are not in the outputs; the agent's read_document questions targeted other sections and the output listed pages 21-25 as available but they were not requested. Both gaps could be filled with further read_document calls. Arrangements and the core design choices for both projects are covered.

### Q4-03 (pass)

- Run 1: fail: grounded (server): The get_project output gives 'Total project cost (all sources...): US$31.70 million' alongside a current World Bank commitment of US$41.70 million, and it does not flag the mismatch. The Project Paper (read_document pages 9 and 19, Table 2) shows total cost of US$48.7 million including the US$7 million AF, and US$41.70 million as the last approved IDA amount. The record's total is therefore under the wrong label and contradicts the paper, with no warning. The other values checked (closing date 30 June 2027, the withdrawal conditions, the allocations of SDR 4.3m/0.9m, and the page citations) are consistent with the documents. · complete (calls): The reference answer covers the status of milestones from the latest ISR (AF effective 21 Nov 2025; substation construction started June 2026; six mini-grids due 30 Nov 2026). The agent never read ISR 40111321 page 2, so these facts are absent from the outputs. Page 13 of the Project Paper, which holds the 77.57% disbursement figure and the GBAO winter delay, was also never requested, although the outline showed it. The agreement pages (3, 6-8, 10-11) and paper pages 19-22 and 26 were returned, so the commitments and the restructuring changes are covered.
- Run 2: pass: complete (calls): Expected page 13 of the Project Paper (40027707) was never returned. The agent read pages 1-5, 6-12, 17-22, 26-40 and skipped 13-16, although read_document said 'ask with pages 13-17'. The reference's item that the mini-grids were delayed by winter and that 77.57% (US$31.25m) was disbursed, cited to p. 13, is therefore absent. The latest ISR (40111321, p. 2) was also never read. Its status items (AF effective 21 Nov 2025, substation construction began June 2026, six mini-grids due 30 Nov 2026) are optional-source detail, but get_project does not supply them.
- Run 3: pass: complete (calls): The outputs lack several reference items because the agent never requested them. Project Paper p.13 (77.57% disbursed, winter delays in GBAO) was not read; the agent read pages 1-5, 17-22, 26-30 and 31-36, and p.13 falls outside those ranges. The new livelihoods and farmer indicators on p.54 (Annex 1) were not read, although p.21 points to Annex 1. The ISR (40111321) was never read, so the status in the reference (substation construction began June 2026, six mini-grids due 30 November 2026) is absent. The get_project output gives only ISR ratings and 2024-dated indicator values, which are not an acceptable substitute for that status.

### Q4-05 (pass)

- Run 1: fail: grounded (server): The ISR pages match the reference values: 59,700 against 245,000; 55,061 against 43,126; 14-24 hours against 14; 3 against 3 with baseline 20; PDO Satisfactory and IP Moderately Satisfactory on page 1. The get_project output contradicts the ISR on the same PDO indicators. It gives indicator 1 ('People provided with new or improved electricity service') a target of 43,126 dated 2025-12-31, where the ISR gives 245,000 by June 2027. It also gives that indicator a latest value of 4,316 (2024-03-11) and the micro-grid duration a latest value of 6 (2024-03-11). The 2024 dates are disclosed, but the record gives no warning that its targets and values differ from the latest ISR, and the 43,126 target sits under the wrong indicator label.
- Run 2: pass
- Run 3: pass

### Q4-07 (pass)

- Run 1: pass
- Run 2: pass: complete (calls): The rubric items are covered: the current packages, their statuses and the planned milestones/completion dates appear in the 40137640 pages 2-3 STEP tables, and the textual 2019-2020 package list with estimates is on page 1. However, the reference answer's 'timing in context' item (June 2026 ISR reporting substation construction started and hydropower mini-grids due by 30 November 2026) is not in any output. get_project points to the ISR dated 2026-06-23 (document 40111321) but the agent never searched for or read that ISR, so the narrative is absent.
- Run 3: pass: complete (calls): The reference answer's 'Timing in context' item (the June 2026 ISR saying substation construction started in June 2026 and hydropower mini-grids due by 30 November 2026) is not in the outputs. get_project named the ISR dated 2026-06-23 (document 40111321) but returned only its ratings, and the agent never called read_document on that ISR. The package summary itself is covered by the STEP pages.
