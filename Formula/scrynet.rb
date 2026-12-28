class Scrynet < Formula
  desc "Terminal browser that fetches pages as clean, tracker-free markdown"
  homepage "https://pixu1980.github.io/scrynet/"
  url "https://github.com/pixu1980/scrynet/releases/download/v0.1.0/scrynet-0.1.0.tar.gz"
  sha256 "256d347563e08920bc8ec3274eecb248021d23acfbc6e0792f9f9fc51030b37b"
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
