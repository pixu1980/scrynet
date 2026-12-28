class Scrynet < Formula
  desc "Terminal browser that fetches pages as clean, tracker-free markdown"
  homepage "https://pixu1980.github.io/scrynet/"
  url "https://github.com/pixu1980/scrynet/releases/download/v0.1.0/scrynet-0.1.0.tar.gz"
  sha256 "0199af501da5c55ce4c17b23e42c7cdc4cca88017e81ac7db517818575a6e969"
  license "MIT"

  depends_on "node"

  def install
    libexec.install Dir["*"]
    (bin/"scrynet").write <<~EOS
      #!/bin/bash
      exec "#{HOMEBREW_PREFIX}/opt/node/bin/node" "#{libexec}/dist/src/index.js" "$@"
    EOS
    chmod 0755, bin/"scrynet"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/scrynet --version")
    assert_match "Usage: scrynet", shell_output("#{bin}/scrynet --help")
  end
end
