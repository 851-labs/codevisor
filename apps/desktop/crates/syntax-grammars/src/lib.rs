pub const NOTICES: &str = concat!(
    include_str!("../../../../../packages/swift/CodeHighlighter/Resources/ThirdPartyNotices.txt"),
    "\n\n",
    include_str!(
        "../../../../../packages/swift/CodeHighlighter/Vendor/runtime/lib/src/unicode/LICENSE"
    ),
);
