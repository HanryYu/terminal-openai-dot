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

  def caveats
    <<~EOS
      To enable automatic Rex server reload recovery (chat + side panel), run:
        openai-dot --setup-rex-resume

      Before uninstalling with Homebrew, remove the managed Rex rule:
        openai-dot --remove-rex-resume && brew uninstall openai-dot
    EOS
  end

  test do
    assert_match "openai-dot", shell_output("#{bin}/openai-dot --help")
    assert_match "resume.trust.openai_dot", shell_output("#{bin}/openai-dot --rex-resume-rule")
  end
end
