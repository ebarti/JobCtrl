// The harness executes only these fixed predecessors. Hosted checkouts fetch
// missing objects from the same inventory before running the upgrade journeys.
export const requirementsRetryPredecessor = "e9e02e6e2fc4c402c43adf93478b1153ebd1e0f0";
export const partitionSourceSlotsPredecessor = "bc1b7f432cf869c9ed81e6aa86a6189d1d58761e";
export const standaloneFitReceiptPredecessor = partitionSourceSlotsPredecessor;

export const partitionRefreshPredecessor = "6e1b5765054b03cea1402b3ea1f1eeb01066c30c";
export const postingV13Predecessor = "34a953268a20a8c1e01a1897a166d9647b3d0ac2";

export const groupedSearchWordingPredecessor = "06d51a734e127f9be448fffd57c71812347ac9b8";

export const sharedSearchPredecessor = "34a953268a20a8c1e01a1897a166d9647b3d0ac2";

export const draftReceiptPredecessor = "1ff35ec1048e3b47906c9c5c2c75d77a83ef94a2";

export const resumeSelectionPredecessor = "8df7ec6af62c1d9f9e316af885334bac45e3e5ae";

export const resumeWordingIdPredecessor = "7d3d08b411c7a92c3d0de905b72e7f8a8edaf787";

export const fitQuoteRefusalPredecessor = "c74623024774976da7edde04836063340b549e1c";
export const chromeReaderStagePredecessor = "89e6b62198e4525480ea4a03008385bdc7671cd5";

export const upgradeRevisions = Object.freeze([
  "db8043d5f86389e1427d5335e3da336dc35437f6",
  "8ab86e9232d66fff9795906e061d208e7a057d8b",
  "5b9db7ddfa20fa2d618687da1b311e2287286679",
  "6e4131061fb41aab4743701084a7c74a19fa21f3",
  "943c8b4d0c6f4a15521e10c04a015de726bfcbb9",
  "6f46b0ba5913383b7c57ffcce986729fa0bdbf0e",
  "5d3fda5352fe4418332b989c05f710e0529f578c",
  "df06b08ae201f7a73dc2c359944c06daf517c69e",
  "b49dc52e3d727356870317069304ac6ceb9f1237",
  "38ef94613ebb7c0413d8d5ee89987ef860f53b13",
  "e41c55189285697549ea35d40bb62b4070c9462b",
  "e804fac0cf71f3294a71d77d43cc098f133bab34",
  "c74d8ae3e43c55ae57c6d2bcb9e024c42f27d708",
  "29d571dd2556e4add85964ec35a67a3172f5eb90",
  "17f9ce5be1de2f21735fb27d5dfe8f6d1b7c8118",
  "8505435bbbf11d516c4b42b83df1337643b27456",
  "9a9baa49dd5c8308879868f0d054e97c05a9e338",
  "cdc0d78160826a9ad166ec07e15a3793ad80e93b",
  "e54f15b0b1e517c07e202bad5e909dcbd8ebbaae",
  requirementsRetryPredecessor,
  standaloneFitReceiptPredecessor,
  partitionRefreshPredecessor,
  postingV13Predecessor,
  groupedSearchWordingPredecessor,
  sharedSearchPredecessor,
  draftReceiptPredecessor,
  fitQuoteRefusalPredecessor,
  chromeReaderStagePredecessor,
  resumeSelectionPredecessor,
  resumeWordingIdPredecessor,
  "be1085c42a6b477eb632fc7b9677341d7eeb6bd2",
  "e23c0c3ca2d1c6d473a44b54c367ddc16343cbee",
]);
