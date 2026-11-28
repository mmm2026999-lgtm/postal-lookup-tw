import json
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data" / "parsed"


class BuiltDataTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.report = json.loads((DATA / "coverage-report.json").read_text(encoding="utf-8"))
        cls.index = json.loads((DATA / "search-index.json").read_text(encoding="utf-8"))

    def test_road_workbook_version_and_count(self):
        self.assertEqual(self.report["roads"]["worksheetRows"], 123400)
        self.assertLess(self.report["roads"]["usableRows"], self.report["roads"]["worksheetRows"])
        self.assertIn("26.10.1", self.report["roads"]["versions"])
        self.assertIn("2026-10-30", self.report["roads"]["updateDates"])

    def test_village_pdf_extraction(self):
        self.assertEqual(self.report["villages"]["pdfPageCount"], 142)
        self.assertGreater(self.report["villages"]["recordCount"], 7000)
        self.assertTrue((DATA / "村里代碼檔-115年9月-抽取原文.txt").exists())

    def test_historical_code_table_is_not_current_canonical(self):
        self.assertTrue(self.report["administrativeCodes"]["historicalNamesPresent"])
        self.assertFalse(self.report["administrativeCodes"]["usableAsCurrentCanonicalNames"])

    def test_legacy_postal_prefix_table_is_parsed_without_duplicates(self):
        table = self.report["postalCodeTable"]
        self.assertEqual(table["sourceActivationDate"], "103.12.25")
        self.assertEqual(table["sourceRecordCount"], 368)
        self.assertEqual(table["distinctPostalCodes"], 368)
        self.assertEqual(table["countyCount"], 22)
        self.assertEqual(table["unresolvedRows"], [])
        self.assertEqual(table["duplicatePostalCodes"], {})

    def test_shortcut_workbook_rows_are_explicitly_linked_by_three_digit_code(self):
        self.assertIn("368 source area/code rows", self.report["coverage"]["postalCodeMapping"])
        shortcut = self.report["shortcutWorkbook"]
        self.assertEqual(shortcut["worksheetRows"], 154)
        self.assertEqual(shortcut["nonemptyRuleRows"], 153)
        self.assertEqual(shortcut["blankRows"], [41])
        self.assertEqual(shortcut["rulesMatchingHistoricalPostalTableByCode"], 153)
        self.assertEqual(shortcut["codesWithoutShortcutRow"], 215)
        self.assertEqual(len(self.index["postalCodes"]), 368)
        self.assertEqual(self.index["postalCodes"][0][0], "100")
        self.assertEqual(self.index["postalCodes"][0][1], "臺北市")
        self.assertFalse(self.index.get("officialExpressSources"))
        rule = next(r for r in self.index["expressRules"] if r["postalCode"] == "260")
        self.assertEqual(rule["areaLabel"], "宜蘭縣宜蘭市")
        self.assertEqual(rule["officialRuleText"], "全區開辦")
        self.assertEqual(rule["status"], "fast")
        self.assertTrue(rule["postalTableCodeMatch"])
        self.assertEqual(len(self.index["expressRules"]), 153)
        self.assertTrue(all(r["sourceRow"] > 1 for r in self.index["expressRules"]))

    def test_cross_reference_counts_are_explicit(self):
        x = self.report["crossReferences"]
        self.assertEqual(x["villageDistrictCodesFoundInAdministrativeCodeFile"], x["villageRecords"])
        self.assertEqual(len(x["roadCountiesPresent"]), 20)
        self.assertEqual(len(x["roadCountiesMissingFrom22CountyList"]), 2)
        self.assertEqual(self.report["villagePostalCrossReference"]["villageRowsWithPostalCodeLink"], 7781)
        self.assertEqual(self.report["villagePostalCrossReference"]["allVillageRows"], 7781)
        self.assertEqual(len(self.report["villagePostalCrossReference"]["legacyCountyAliasesApplied"]), 5)
        self.assertEqual(len(self.report["villagePostalCrossReference"]["parentCountyFallbacksApplied"]), 2)

    def test_national_road_directory_links_road_to_district(self):
        roads = json.loads((DATA / "road-directory.json").read_text(encoding="utf-8"))
        report = self.report["nationalRoadDirectory"]
        self.assertEqual(len(roads), 35789)
        self.assertEqual(report["townshipDistrictCount"], 361)
        self.assertEqual(report["duplicateRows"], 9)
        keelung_yuemei = [r for r in roads if r["county"] == "基隆市" and r["name"] == "月眉路"]
        self.assertEqual(len(keelung_yuemei), 1)
        self.assertEqual(keelung_yuemei[0]["district"], "基隆市信義區")
        self.assertEqual(report["postalTableJoin"]["unmappedRoadRows"], 0)


if __name__ == "__main__":
    unittest.main()
