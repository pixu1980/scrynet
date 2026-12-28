class Scrynet < Formula
  desc "Terminal browser that fetches pages as clean, tracker-free markdown"
  homepage "https://pixu1980.github.io/scrynet/"
  url "https://github.com/pixu1980/scrynet/releases/download/v0.1.0/scrynet-0.1.0.tar.gz"
  sha256 "5e24d6decd63da97d8450b3b4f6238c3c1f6a45e5a3310930d848f64b0fa2503"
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
