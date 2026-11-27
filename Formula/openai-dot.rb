class OpenaiDot < Formula
  desc "Lightweight terminal client for OpenAI Dot cloud conversations"
  homepage "https://github.com/HanryYu/terminal-openai-dot"
  license "MIT"
  head "https://github.com/HanryYu/terminal-openai-dot.git", branch: "main"

  depends_on "node"

  def install
    libexec.install "dot", "package.json", "package-lock.json", "tsconfig.json", "src"
    cd libexec do
      system "npm", "ci", "--omit=dev", "--no-audit", "--no-fund"
    end
    chmod 0755, libexec/"dot"
    bin.install_symlink libexec/"dot" => "openai-dot"
  end

  test do
    assert_match "openai-dot", shell_output("#{bin}/openai-dot --help")
  end
end
