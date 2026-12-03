# 类和实例

# 在python中，定义类是通过class关键字

class Student:
  pass

harrio = Student()  # 创建一个实例

harrio.name = 'harrio'  # 给实例绑定一个属性

print(harrio)  # 输出结果为 <__main__.Student object at 0x7f8c1c2e0d30>
print(harrio.name)  # 输出结果为 harrio