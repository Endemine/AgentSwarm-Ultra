import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { resolve, join } from "node:path";
import type { Skill } from "../types.js";
import type { LLMProvider } from "../llm/provider.js";

const SAFE_NAME_RE = /^[a-zA-Z0-9_-]+$/;

export class SkillStore {
  private skillsDir: string;
  private defaultModel: string;
  private skills: Map<string, Skill> = new Map();

  constructor(skillsDir: string, defaultModel = "claude-haiku-4-5-20251001") {
    this.skillsDir = skillsDir;
    this.defaultModel = defaultModel;
    mkdirSync(this.skillsDir, { recursive: true });
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    const files = readdirSync(this.skillsDir).filter((f) => f.endsWith(".json"));
    for (const file of files) {
      try {
        const content = readFileSync(resolve(this.skillsDir, file), "utf-8");
        const skill = JSON.parse(content) as Skill;
        if (skill.name && skill.agentRole && skill.systemPromptAddition) {
          this.skills.set(skill.name, skill);
        }
      } catch (err) {
        console.error(`[SKILLS] Failed to load ${file}: ${err}`);
      }
    }
  }

  private validateName(name: string): void {
    if (!SAFE_NAME_RE.test(name)) {
      throw new Error(`Invalid skill name "${name}". Only alphanumeric, hyphens, and underscores allowed.`);
    }
  }

  private saveToDisk(name: string, skill: Skill): void {
    mkdirSync(this.skillsDir, { recursive: true });
    const filePath = resolve(this.skillsDir, `${name}.json`);
    writeFileSync(filePath, JSON.stringify(skill, null, 2), "utf-8");
  }

  list(): Skill[] {
    return Array.from(this.skills.values());
  }

  get(name: string): Skill | undefined {
    return this.skills.get(name);
  }

  getSkillsForRole(agentRole: string): Skill[] {
    return this.list().filter((s) => s.agentRole === agentRole);
  }

  async create(
    name: string,
    description: string,
    agentRole: string,
    referenceContent: string,
    provider: LLMProvider
  ): Promise<Skill> {
    this.validateName(name);

    const result = await provider.chat({
      model: this.defaultModel,
      system:
        "Analyze the reference content and extract a reusable skill. Describe the patterns, conventions, style, and structure. Output as a system prompt addition that would help an AI agent reproduce work of this quality and style.",
      messages: [
        {
          role: "user",
          content: `Reference content to learn from:\n\n${referenceContent}`,
        },
      ],
      maxTokens: 2048,
      temperature: 0.3,
    });

    const skill: Skill = {
      name,
      description,
      agentRole,
      systemPromptAddition: result.content,
    };

    this.skills.set(name, skill);
    this.saveToDisk(name, skill);

    return skill;
  }

  delete(name: string): void {
    this.validateName(name);
    this.skills.delete(name);
    const filePath = resolve(this.skillsDir, `${name}.json`);
    try {
      unlinkSync(filePath);
    } catch {}
  }

  injectSkills(prompt: string, agentRole: string): string {
    const skills = this.getSkillsForRole(agentRole);
    if (skills.length === 0) return prompt;

    const additions = skills.map((s) => s.systemPromptAddition).join("\n\n");
    return `${prompt}\n\n## Inherited Skills & Patterns\n${additions}`;
  }
}
