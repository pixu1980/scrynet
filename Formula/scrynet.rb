class Scrynet < Formula
  desc "Terminal browser that fetches pages as clean, tracker-free markdown"
  homepage "https://pixu1980.github.io/scrynet/"
  url "https://github.com/pixu1980/scrynet/releases/download/v0.1.0/scrynet-0.1.0.tar.gz"
  sha256 "a000333617e87d20d8486eb13ca3af699f5cfdc4e8096046cac3de83cffdef92"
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
